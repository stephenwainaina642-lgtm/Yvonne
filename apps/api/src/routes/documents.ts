import { Router, type Request, type Response } from 'express';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';

export function createDocumentsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/',
    requirePermission('documents:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const documents = await deps.prisma.document.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true, type: true, status: true, fileName: true, mimeType: true, sizeBytes: true,
          uploadedById: true, supplierId: true, customerId: true, createdAt: true,
        },
      });
      res.json({ data: documents });
    }),
  );

  return router;
}
