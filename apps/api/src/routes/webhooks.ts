import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { Errors } from '@yvonne/shared';
import { z } from 'zod';
import { decryptSecret } from '@yvonne/email';
import { verifyWebhookSignature } from '@yvonne/integrations';
import { asyncHandler } from '../middleware/auth';
import { recordAudit } from '../lib/audit';
import type { AppDeps } from '../types';
import { processWebhookEvent } from '../services/integrations-service';

const eventSchema = z.object({
  eventId: z.string().trim().min(1).max(200),
  eventType: z.string().trim().min(1).max(120),
  payload: z.unknown(),
});

function signatureHeader(req: Request): string | undefined {
  for (const key of ['x-yvonne-signature', 'x-signature', 'x-nexapos-signature']) {
    const value = req.headers[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function rawBodyString(req: Request): string {
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  return JSON.stringify(req.body ?? {});
}

/** Public, signature-verified webhook ingestion. Mounted at /api/webhooks where raw body is captured. */
export function createWebhooksRouter(deps: AppDeps): Router {
  const router = Router();

  router.post(
    '/:integrationId',
    asyncHandler(async (req: Request, res: Response) => {
      const integrationId = z.string().cuid().parse(req.params.integrationId);
      const integration = await deps.prisma.integration.findUnique({
        where: { id: integrationId },
      });
      if (!integration || !integration.webhookSecretCiphertext) {
        throw Errors.notFound('Integration or webhook secret');
      }

      const secret = decryptSecret(integration.webhookSecretCiphertext, deps.config.encryptionKey);
      const raw = rawBodyString(req);
      const verified = verifyWebhookSignature({
        secret,
        rawBody: raw,
        header: signatureHeader(req),
      });
      if (!verified.valid) {
        await recordAudit(deps.prisma, {
          organizationId: integration.organizationId,
          businessId: integration.businessId,
          actorType: 'SYSTEM',
          actorId: `webhook:${integration.id}`,
          action: 'integration.webhook_rejected',
          entityType: 'Integration',
          entityId: integration.id,
          after: { reason: verified.reason ?? 'SIGNATURE_INVALID' },
        });
        throw Errors.unauthorized(`Webhook signature verification failed: ${verified.reason ?? 'SIGNATURE_INVALID'}`);
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        throw Errors.validation('Webhook body must be valid JSON');
      }
      const input = eventSchema.parse(parsedBody);

      const existing = await deps.prisma.webhookEvent.findUnique({
        where: { integrationId_eventId: { integrationId: integration.id, eventId: input.eventId } },
      });
      if (existing) {
        res.status(200).json({
          data: { eventId: existing.eventId, status: existing.status, duplicate: true, result: existing.result },
        });
        return;
      }

      const safeHeaders = Object.fromEntries(
        Object.entries(req.headers).filter(([key]) => !/signature|authorization|cookie/i.test(key) && typeof req.headers[key] === 'string'),
      );

      let created;
      try {
        created = await deps.prisma.webhookEvent.create({
          data: {
            integrationId: integration.id,
            businessId: integration.businessId,
            provider: integration.provider,
            eventId: input.eventId,
            eventType: input.eventType,
            payload: input.payload as Prisma.InputJsonValue,
            headers: safeHeaders as Prisma.InputJsonValue,
            signatureValid: true,
            status: 'RECEIVED',
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const duplicate = await deps.prisma.webhookEvent.findUnique({
            where: { integrationId_eventId: { integrationId: integration.id, eventId: input.eventId } },
          });
          res.status(200).json({
            data: { eventId: input.eventId, status: duplicate?.status ?? 'RECEIVED', duplicate: true, result: duplicate?.result ?? null },
          });
          return;
        }
        throw error;
      }

      const outcome = await processWebhookEvent(deps, created.id);
      res.status(200).json({
        data: { eventId: outcome.eventId, status: outcome.status, duplicate: false, result: outcome.result },
      });
    }),
  );

  return router;
}
