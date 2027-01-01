import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors, dec, parseDateOnly } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import { parse, pageMeta } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';

export function createTaxRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Tax Rates ────────────────────────────────────────────────────────────────

  router.get(
    '/tax/rates',
    requirePermission('tax:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const rates = await deps.prisma.taxRate.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { jurisdictionCode: 'asc' },
      });
      res.json({ data: rates });
    }),
  );

  router.post(
    '/tax/rates',
    requirePermission('tax:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(z.object({
        jurisdictionCode: z.string().trim(),
        code: z.string().trim(),
        name: z.string().trim(),
        rate: z.string().transform((v) => dec(v)),
        taxType: z.string().trim(),
        effectiveFrom: z.string().transform((v) => parseDateOnly(v)),
        effectiveTo: z.string().transform((v) => parseDateOnly(v)).optional(),
      }), req.body);
      const rate = await deps.prisma.taxRate.create({
        data: {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          jurisdictionCode: input.jurisdictionCode,
          code: input.code,
          name: input.name,
          rate: input.rate,
          taxType: input.taxType,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          isActive: true,
        },
      });
      await recordAudit(deps.prisma, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'tax.rate_created',
        entityType: 'TaxRate',
        entityId: rate.id,
        after: { jurisdictionCode: rate.jurisdictionCode, rate: rate.rate.toString(), taxType: rate.taxType },
      });
      res.status(201).json({ data: rate });
    }),
  );

  // ── Tax Returns ─────────────────────────────────────────────────────────────

  router.get(
    '/tax/returns',
    requirePermission('tax:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const returns = await deps.prisma.taxReturn.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { periodStart: 'desc' },
      });
      res.json({ data: returns });
    }),
  );

  router.post(
    '/tax/returns',
    requirePermission('tax:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(z.object({
        jurisdictionCode: z.string().trim(),
        taxType: z.string().trim(),
        periodStart: z.string().trim(),
        periodEnd: z.string().trim(),
        dueDate: z.string().trim().optional(),
        notes: z.string().trim().optional(),
      }), req.body);
      const taxReturn = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.taxReturn.create({
          data: {
            businessId: tenant.businessId,
            jurisdictionCode: input.jurisdictionCode,
            taxType: input.taxType,
            periodStart: parseDateOnly(input.periodStart),
            periodEnd: parseDateOnly(input.periodEnd),
            dueDate: input.dueDate ? parseDateOnly(input.dueDate) : null,
            status: 'DRAFT',
            amounts: '{}',
            notes: input.notes ?? null,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'tax.return_drafted',
          entityType: 'TaxReturn',
          entityId: created.id,
          after: { jurisdictionCode: input.jurisdictionCode, taxType: input.taxType, status: 'DRAFT' },
        });
        return created;
      });
      res.status(201).json({ data: taxReturn });
    }),
  );

  // ── Compliance Tasks ─────────────────────────────────────────────────────────

  router.get(
    '/tax/compliance-tasks',
    requirePermission('tax:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const tasks = await deps.prisma.complianceTask.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { dueDate: 'asc' },
      });
      res.json({ data: tasks });
    }),
  );

  router.patch(
    '/tax/compliance-tasks/:taskId',
    requirePermission('tax:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const taskId = String(req.params.taskId);
      const input = z.object({ status: z.enum(['UPCOMING', 'DUE', 'COMPLETED', 'OVERDUE']) }).parse(req.body);
      const task = await deps.prisma.complianceTask.update({
        where: { id: taskId, businessId: tenant.businessId },
        data: { status: input.status },
      });
      await recordAudit(deps.prisma, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'tax.compliance_task_updated',
        entityType: 'ComplianceTask',
        entityId: task.id,
        after: { status: input.status },
      });
      res.json({ data: task });
    }),
  );

  return router;
}
