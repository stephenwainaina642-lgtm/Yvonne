import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { runAssistantTurn } from '../services/assistant';

export function createAssistantRouter(deps: AppDeps): Router {
  const router = Router();

  // ── List agent sessions ────────────────────────────────────────────────────

  router.get(
    '/sessions',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const sessions = await deps.prisma.agentSession.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { updatedAt: 'desc' },
      });
      res.json({ data: sessions });
    }),
  );

  // ── Run one assistant turn (text channel) ──────────────────────────────────

  router.post(
    '/turn',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      if (!tenant.userId) {
        throw Errors.forbidden('The assistant is only available to signed-in users');
      }
      const input = validateBody(z.object({ message: z.string().trim().min(1).max(2000) }), req.body);
      // Reuse the active session for this user, or create a new one.
      let session = await deps.prisma.agentSession.findFirst({
        where: { businessId: tenant.businessId, userId: tenant.userId, status: 'ACTIVE' },
        orderBy: { updatedAt: 'desc' },
      });
      if (!session) {
        session = await deps.prisma.agentSession.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            userId: tenant.userId,
            title: 'Yvonne conversation',
            channel: 'TEXT',
            status: 'ACTIVE',
          },
        });
      }
      const result = await runAssistantTurn(deps, tenant, session, {
        content: input.message,
        channel: 'TEXT',
        userName: tenant.actorId,
      });
      res.json({ data: result });
    }),
  );

  // ── List messages for a session ─────────────────────────────────────────────

  router.get(
    '/sessions/:id/messages',
    requirePermission('assistant:use'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const session = await deps.prisma.agentSession.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!session) throw Errors.notFound('Agent session');
      const messages = await deps.prisma.agentMessage.findMany({
        where: { sessionId: id },
        orderBy: { createdAt: 'asc' },
      });
      res.json({ data: messages });
    }),
  );

  return router;
}
