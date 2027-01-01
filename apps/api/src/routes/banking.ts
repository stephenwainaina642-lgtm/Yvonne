import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';

export function createBankingRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/accounts',
    requirePermission('banking:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const accounts = await deps.prisma.bankAccount.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { name: 'asc' },
      });
      res.json({ data: accounts });
    }),
  );

  router.post(
    '/accounts',
    requirePermission('banking:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(z.object({
        name: z.string().trim().min(1).max(120),
        bankName: z.string().trim().min(1).max(120),
        accountNumberMasked: z.string().trim().min(1).max(40),
        currency: z.string().trim().toUpperCase().length(3).default('KES'),
        glAccountId: z.string().cuid(),
        openingBalance: z.coerce.number().default(0),
      }), req.body);
      const gl = await deps.prisma.account.findFirst({ where: { id: input.glAccountId, businessId: tenant.businessId } });
      if (!gl) throw Errors.validation('glAccountId must reference an account in this business');
      const account = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.bankAccount.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            name: input.name,
            bankName: input.bankName,
            accountNumberMasked: input.accountNumberMasked,
            currency: input.currency,
            glAccountId: input.glAccountId,
            openingBalance: input.openingBalance,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'bank_account.created',
          entityType: 'BankAccount',
          entityId: created.id,
          after: { name: created.name, bankName: created.bankName, currency: created.currency },
        });
        return created;
      });
      res.status(201).json({ data: { account } });
    }),
  );

  router.get(
    '/transactions',
    requirePermission('banking:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const transactions = await deps.prisma.bankTransaction.findMany({
        where: { bankAccount: { businessId: tenant.businessId } },
        orderBy: { date: 'desc' },
        take: 100,
        include: { bankAccount: { select: { name: true, currency: true } } },
      });
      res.json({ data: transactions });
    }),
  );

  return router;
}
