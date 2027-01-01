import { Router, type Request, type Response } from 'express';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';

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
