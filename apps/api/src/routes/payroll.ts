import { Router, type Request, type Response } from 'express';
import { Errors, parseDateOnly } from '@yvonne/shared';
import { z } from 'zod';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { createPayrollRunRecord } from '../services/payroll';
import { createApprovalRequest } from '../services/approval-service';

export function createPayrollRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Employees ───────────────────────────────────────────────────────────────

  router.get(
    '/payroll/employees',
    requirePermission('payroll:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const employees = await deps.prisma.employee.findMany({
        where: { businessId: tenant.businessId, isActive: true },
        orderBy: { lastName: 'asc', firstName: 'asc' },
      });
      res.json({ data: employees });
    }),
  );

  router.post(
    '/payroll/employees',
    requirePermission('payroll:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          employeeNumber: z.string().trim().min(1).max(40),
          firstName: z.string().trim().min(1).max(80),
          lastName: z.string().trim().min(1).max(80),
          email: z.string().trim().email().optional(),
          phone: z.string().trim().max(40).optional(),
          position: z.string().trim().min(1).max(100),
          department: z.string().trim().max(100).optional(),
          hireDate: z.string().transform((v) => parseDateOnly(v)),
          baseSalary: z.coerce.number().positive(),
          currency: z.string().optional(),
          payFrequency: z.enum(['MONTHLY', 'BIWEEKLY', 'WEEKLY']).default('MONTHLY'),
          taxId: z.string().trim().max(60).optional(),
          bankAccountMasked: z.string().trim().max(60).optional(),
        }),
        req.body,
      );
      const employee = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.employee.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            employeeNumber: input.employeeNumber,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email ?? null,
            phone: input.phone ?? null,
            position: input.position,
            department: input.department ?? null,
            hireDate: input.hireDate,
            baseSalary: input.baseSalary,
            currency: input.currency ?? tenant.baseCurrency,
            payFrequency: input.payFrequency,
            taxId: input.taxId ?? null,
            bankAccountMasked: input.bankAccountMasked ?? null,
            isActive: true,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'employee.created',
          entityType: 'Employee',
          entityId: created.id,
          after: {
            firstName: created.firstName,
            lastName: created.lastName,
            baseSalary: created.baseSalary.toString(),
          },
        });
        return created;
      });
      res.status(201).json({ data: { employee } });
    }),
  );

  router.get(
    '/payroll/employees/:employeeId',
    requirePermission('payroll:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const employeeId = z.string().cuid().parse(req.params.employeeId);
      const employee = await deps.prisma.employee.findFirst({
        where: { id: employeeId, businessId: tenant.businessId },
      });
      if (!employee) throw Errors.notFound('Employee');
      res.json({ data: { employee } });
    }),
  );

  // ── Payroll Runs ────────────────────────────────────────────────────────────

  router.get(
    '/payroll/runs',
    requirePermission('payroll:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const runs = await deps.prisma.payrollRun.findMany({
        where: { businessId: tenant.businessId },
        include: {
          payslips: { orderBy: { employeeId: 'asc' } },
        },
        orderBy: { periodStart: 'desc' },
      });
      res.json({ data: runs });
    }),
  );

  router.post(
    '/payroll/runs',
    requirePermission('payroll:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          periodStart: z.string(),
          periodEnd: z.string(),
          payDate: z.string(),
          employeeIds: z.array(z.string()).optional(),
          adjustments: z
            .array(
              z.object({
                employeeId: z.string(),
                additions: z.coerce.number().nonnegative().default(0),
                deductions: z.coerce.number().nonnegative().default(0),
              }),
            )
            .max(500)
            .optional(),
          notes: z.string().trim().max(500).optional(),
        }),
        req.body,
      );
      const run = await deps.prisma.$transaction(async (tx) =>
        createPayrollRunRecord(tx, tenant, {
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          payDate: input.payDate,
          employeeIds: input.employeeIds,
          adjustments: input.adjustments?.map((a) => ({
            employeeId: a.employeeId,
            additions: a.additions.toString(),
            deductions: a.deductions.toString(),
          })),
          notes: input.notes,
        }),
      );
      res.status(201).json({ data: { run } });
    }),
  );

  // Approve a payroll run → class C action "payroll.approve"
  router.post(
    '/payroll/runs/:runId/approve',
    requirePermission('payroll:approve'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const runId = z.string().cuid().parse(req.params.runId);
      const run = await deps.prisma.payrollRun.findFirst({
        where: { id: runId, businessId: tenant.businessId },
      });
      if (!run) throw Errors.notFound('Payroll run');
      if (run.status !== 'DRAFT') {
        throw Errors.conflict(`Payroll run ${run.id} is ${run.status}`, {
          code: 'INVALID_STATE',
        });
      }

      const approval = await createApprovalRequest(deps.prisma, tenant, {
        actionType: 'payroll.approve',
        title: `Approve payroll run ${run.runNumber}`,
        description: `Approval requested to post payroll run ${run.runNumber} for period ${run.periodStart.toISOString().slice(0, 10)} to ${run.periodEnd.toISOString().slice(0, 10)} for ${run.grossTotal} ${tenant.baseCurrency}. This is a class C action requiring a different human with payroll:approve and approvals:decide permissions.`,
        amount: run.grossTotal.toString(),
        currency: tenant.baseCurrency,
        payload: { payrollRunId: runId },
        evidence: { periodStart: run.periodStart.toISOString(), periodEnd: run.periodEnd.toISOString() },
        requestedById: tenant.userId ?? tenant.actorId,
        requestedByType: tenant.actorType,
      });

      res.status(202).json({
        data: {
          status: 'PENDING_APPROVAL',
          approvalRequest: approval,
          note: 'Payroll approval is a class C action. A different human with payroll:approve and approvals:decide must approve it before posting.',
        },
      });
    }),
  );

  return router;
}
