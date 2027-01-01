import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { z } from 'zod';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';

export function createAuditRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/audit/logs',
    requirePermission('audit:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const query = validateBody(
        z.object({
          organizationId: z.string().cuid().optional(),
          action: z.string().trim().max(100).optional(),
          entityType: z.string().trim().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(50),
        }),
        req.query,
      );
      const where: Prisma.AuditLogWhereInput = {
        ...(query.organizationId ? { organizationId: query.organizationId } : {}),
        ...(query.action ? { action: query.action } : {}),
        ...(query.entityType ? { entityType: query.entityType } : {}),
      };
      const logs = await deps.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
      });
      res.json({ data: logs });
    }),
  );

  router.get(
    '/audit/security-events',
    requirePermission('audit:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const events = await deps.prisma.securityEvent.findMany({
        where: { organizationId: tenant.organizationId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ data: events });
    }),
  );

  return router;
}
