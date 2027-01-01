import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { VOICE_LANGUAGES, VOICE_OPTIONS, VOICE_TOOL_NAMES, buildRealtimeSessionPayload, buildVoiceInstructions, isVoiceLanguageEnabled } from '@yvonne/voice';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { runVoiceToolCall } from '../services/assistant';

export function createVoiceRouter(deps: AppDeps): Router {
  const router = Router();

  // ── List voice sessions ────────────────────────────────────────────────────

  router.get(
    '/sessions',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const sessions = await deps.prisma.voiceSession.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { startedAt: 'desc' },
      });
      res.json({ data: sessions });
    }),
  );

  // ── Create a voice session (Realtime session record) ───────────────────────

  router.post(
    '/sessions',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          provider: z.string().trim().min(1).max(60).default('realtime'),
          mode: z.string().trim().min(1).max(60).default('interactive'),
          model: z.string().trim().max(120).optional(),
          voice: z.string().trim().max(120).optional(),
          language: z.string().trim().min(2).max(16).default('en'),
        }),
        req.body,
      );
      const session = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.voiceSession.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            userId: tenant.userId ?? tenant.actorId,
            provider: input.provider,
            mode: input.mode,
            model: input.model ?? null,
            voice: input.voice ?? null,
            language: input.language,
            status: 'ACTIVE',
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'voice_session.created',
          entityType: 'VoiceSession',
          entityId: created.id,
          after: { provider: created.provider, mode: created.mode, language: created.language, status: created.status },
        });
        return created;
      });
      res.status(201).json({ data: { session } });
    }),
  );

  // ── Get a voice session ─────────────────────────────────────────────────────

  router.get(
    '/sessions/:id',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const session = await deps.prisma.voiceSession.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!session) throw Errors.notFound('Voice session');
      res.json({ data: { session } });
    }),
  );

  // ── End a voice session ─────────────────────────────────────────────────────

  router.post(
    '/sessions/:id/end',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const session = await deps.prisma.voiceSession.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!session) throw Errors.notFound('Voice session');
      if (session.status !== 'ACTIVE') {
        throw Errors.conflict(`Voice session is ${session.status} and cannot be ended`, { code: 'INVALID_STATE' });
      }
      const updated = await deps.prisma.voiceSession.update({
        where: { id: session.id },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      res.json({ data: { session: updated } });
    }),
  );

  // ── Voice capability catalog ───────────────────────────────────────────────

  router.get(
    '/tools',
    requirePermission('assistant:use'),
    (_req: Request, res: Response) => {
      res.json({
        data: {
          tools: VOICE_TOOL_NAMES,
          languages: VOICE_LANGUAGES,
          voices: VOICE_OPTIONS,
          fallbackEnabled: deps.config?.voice?.fallbackEnabled ?? true,
          realtimeConfigured: Boolean(deps.config?.voice?.openaiApiKey),
        },
      });
    },
  );

  // ── Realtime ephemeral session ──────────────────────────────────────────────

  router.post(
    '/realtime-session',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      if (!tenant.userId) throw Errors.forbidden('Realtime voice requires a signed-in user');
      const voiceConfig = deps.config?.voice;
      if (!voiceConfig?.openaiApiKey || !voiceConfig?.sessionsUrl) {
        throw Errors.notConfigured('OpenAI Realtime voice');
      }
      const input = validateBody(
        z.object({
          language: z.string().trim().default('en').refine(isVoiceLanguageEnabled, 'This language is not enabled'),
          voice: z.string().trim().max(80).optional(),
          style: z.enum(['professional', 'warm', 'concise']).default('professional'),
        }),
        req.body,
      );
      const voice = input.voice ?? voiceConfig.defaultVoice ?? 'marin';
      const instructions = buildVoiceInstructions({
        businessName: tenant.businessName,
        baseCurrency: tenant.baseCurrency,
        language: input.language,
        style: input.style,
        today: tenant.today,
      });
      const payload = buildRealtimeSessionPayload({
        model: voiceConfig.model ?? 'gpt-realtime',
        voice,
        instructions,
        language: input.language,
      });
      const fetchImpl = deps.fetchImpl ?? fetch;
      const providerRes = await fetchImpl(voiceConfig.sessionsUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${voiceConfig.openaiApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!providerRes.ok) {
        const text = await providerRes.text().catch(() => '');
        throw Errors.unprocessable(`Realtime session creation failed (${providerRes.status}): ${text.slice(0, 200)}`, 'REALTIME_SESSION_FAILED');
      }
      const providerData = (await providerRes.json()) as {
        client_secret?: { value?: string };
        id?: string;
      };
      const ephemeralKey = providerData.client_secret?.value;
      if (!ephemeralKey) {
        throw Errors.unprocessable('Realtime provider did not return an ephemeral key', 'REALTIME_KEY_MISSING');
      }
      const session = await deps.prisma.voiceSession.create({
        data: {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          userId: tenant.userId,
          provider: 'openai-realtime',
          mode: 'interactive',
          model: voiceConfig.model ?? 'gpt-realtime',
          voice,
          language: input.language,
          status: 'ACTIVE',
        },
      });
      res.status(201).json({
        data: {
          ephemeralKey,
          realtimeSessionId: providerData.id ?? null,
          session,
          instructions,
        },
      });
    }),
  );

  // ── Voice tool call (same permission/class gate as text assistant) ──────────

  router.post(
    '/tool-call',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          toolName: z.string().trim().min(1).max(100),
          args: z.record(z.unknown()).default({}),
          sessionId: z.string().cuid().optional(),
        }),
        req.body,
      );
      const outcome = await runVoiceToolCall(deps, tenant, input.sessionId, input.toolName, input.args);
      res.json({ data: outcome });
    }),
  );

  return router;
}
