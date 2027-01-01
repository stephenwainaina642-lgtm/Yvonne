import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { Errors } from '@yvonne/shared';
import { z } from 'zod';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { createIntegrationSchema, updateIntegrationSchema } from '@yvonne/validation';
import { encryptSecret } from '@yvonne/email';
import { newWebhookSecret } from '../services/storage';
import { upsertPostingMapping } from '../services/integrations-service';

export function createIntegrationsRouter(deps: AppDeps): Router {
  const router = Router();
  const ENCRYPTION_KEY = deps.config?.encryptionKey ?? 'test-encryption-key';

  // ── Integrations list ───────────────────────────────────────────────────────

  router.get(
    '/',
    requirePermission('integrations:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const integrations = await deps.prisma.integration.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { createdAt: 'asc' },
      });
      res.json({ data: integrations });
    }),
  );

  // ── Integration create ──────────────────────────────────────────────────────

  router.post(
    '/',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(createIntegrationSchema, req.body);
      const { created, webhookSecretPlaintext } = await deps.prisma.$transaction(async (tx) => {
        const createdIntegration = await tx.integration.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            provider: input.provider,
            name: input.name,
            status: 'DISCONNECTED',
            config: input.config ? (input.config as Prisma.InputJsonValue) : Prisma.JsonNull,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'integration.created',
          entityType: 'Integration',
          entityId: createdIntegration.id,
          after: { provider: createdIntegration.provider, name: createdIntegration.name, status: createdIntegration.status },
        });
        // Generate webhook secret for webhook-capable providers
        let secret: string | null = null;
        if (input.provider === 'NEXAPOS' || input.provider === 'BANK_FEED') {
          secret = newWebhookSecret();
          await tx.integration.update({
            where: { id: createdIntegration.id },
            data: {
              webhookSecretCiphertext: encryptSecret(secret, ENCRYPTION_KEY),
              webhookSecretPrefix: secret.slice(0, 6),
            },
          });
        }
        return { created: createdIntegration, webhookSecretPlaintext: secret };
      });
      res.status(201).json({
        data: { integration: created, ...(webhookSecretPlaintext ? { webhookSecret: webhookSecretPlaintext } : {}) },
      });
    }),
  );

  // ── Integration update ──────────────────────────────────────────────────────

  router.patch(
    '/:id',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(updateIntegrationSchema, req.body);
      const existing = await deps.prisma.integration.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!existing) throw Errors.notFound('Integration');
      const data: Prisma.IntegrationUpdateInput = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.status !== undefined) data.status = input.status;
      if (input.config !== undefined) data.config = input.config as Prisma.InputJsonValue;
      const updated = await deps.prisma.integration.update({
        where: { id: existing.id },
        data,
      });
      res.json({ data: { integration: updated } });
    }),
  );

  // ── Integration credentials (encrypted storage) ─────────────────────────────

  router.get(
    '/:id/credentials',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const creds = await deps.prisma.integrationCredential.findMany({
        where: { integrationId: id },
        include: { integration: { select: { name: true } } },
      });
      // Never return ciphertext
      res.json({ data: creds.map((cred) => {
        const { valueCiphertext: _ciphertext, ...rest } = cred;
        return rest;
      }) });
    }),
  );

  router.post(
    '/:id/credentials',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(z.object({
        key: z.string().trim().min(1).max(60),
        value: z.string().min(1).max(4000),
      }), req.body);
      const existing = await deps.prisma.integration.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!existing) throw Errors.notFound('Integration');
      const cred = await deps.prisma.integrationCredential.create({
        data: {
          integrationId: id,
          key: input.key,
          valueCiphertext: encryptSecret(input.value, ENCRYPTION_KEY),
        },
      });
      res.status(201).json({ data: { credential: { id: cred.id, key: cred.key } } });
    }),
  );

  // ── Webhook events ──────────────────────────────────────────────────────────

  router.get(
    '/:id/webhook-events',
    requirePermission('integrations:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const events = await deps.prisma.webhookEvent.findMany({
        where: { integrationId: id },
        orderBy: { receivedAt: 'desc' },
        take: 100,
      });
      res.json({ data: events });
    }),
  );

  // -- Accounting mappings (provider event -> posting rules) ------------------

  router.get(
    '/:id/mappings',
    requirePermission('integrations:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const integration = await deps.prisma.integration.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!integration) throw Errors.notFound('Integration');
      const mappings = await deps.prisma.accountingMapping.findMany({
        where: { integrationId: integration.id, businessId: tenant.businessId },
        orderBy: [{ eventType: 'asc' }],
      });
      res.json({ data: mappings });
    }),
  );

  router.post(
    '/:id/mappings',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const integration = await deps.prisma.integration.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!integration) throw Errors.notFound('Integration');
      const input = validateBody(
        z.object({
          eventType: z.string().trim().min(1).max(120),
          isActive: z.boolean().default(true),
          mapping: z.record(z.unknown()),
        }),
        req.body,
      );
      const mapping = await upsertPostingMapping(deps.prisma, tenant, integration, input);
      await recordAudit(deps.prisma, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'integration.mapping_upserted',
        entityType: 'AccountingMapping',
        entityId: mapping.id,
        after: { integrationId: integration.id, eventType: mapping.eventType, isActive: mapping.isActive },
      });
      res.status(201).json({ data: { mapping } });
    }),
  );

  // ── Webhook secret (regenerate - returns plaintext once) ────────────────────

  router.post(
    '/:id/webhook-secret',
    requirePermission('integrations:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const integration = await deps.prisma.integration.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!integration) throw Errors.notFound('Integration');
      const newSecret = newWebhookSecret();
      await deps.prisma.integration.update({
        where: { id: integration.id },
        data: {
          webhookSecretCiphertext: encryptSecret(newSecret, ENCRYPTION_KEY),
          webhookSecretPrefix: newSecret.slice(0, 6),
        },
      });
      res.status(201).json({ data: { webhookSecret: newSecret } });
    }),
  );

  return router;
}
