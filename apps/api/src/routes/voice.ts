import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';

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

  return router;
}
