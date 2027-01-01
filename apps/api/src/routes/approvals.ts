import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@yvonne/database';
import { Errors, dec } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { decideApproval, loadPolicies, simulatePolicyWith } from '../services/approval-service';

export function createApprovalsRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Policies ───────────────────────────────────────────────────────────────

  router.get(
    '/policies',
    requirePermission('approvals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const policies = await deps.prisma.approvalPolicy.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { actionType: 'asc' },
      });
      res.json({ data: policies });
    }),
  );

  router.post(
    '/policies',
    requirePermission('approvals:manage_policies'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          actionType: z.string().trim().min(1).max(100),
          executionClass: z.enum(['A', 'B', 'C']),
          autoApprove: z.boolean().default(false),
          thresholdAmount: z.string().trim().optional(),
          currency: z.string().trim().toUpperCase().max(3).optional(),
          requiredPermission: z.string().trim().max(100).optional(),
          isActive: z.boolean().default(true),
        }),
        req.body,
      );
      if (input.thresholdAmount) {
        try {
          if (dec(input.thresholdAmount).lt(0)) throw new Error('negative');
        } catch {
          throw Errors.validation('thresholdAmount must be a non-negative decimal');
        }
      }
      const policy = await deps.prisma.$transaction(async (tx) => {
        const saved = await tx.approvalPolicy.upsert({
          where: { businessId_actionType: { businessId: tenant.businessId, actionType: input.actionType } },
          update: {
            executionClass: input.executionClass,
            autoApprove: input.autoApprove,
            thresholdAmount: input.thresholdAmount ?? null,
            currency: input.currency ?? null,
            requiredPermission: input.requiredPermission ?? null,
            isActive: input.isActive,
          },
          create: {
            businessId: tenant.businessId,
            actionType: input.actionType,
            executionClass: input.executionClass,
            autoApprove: input.autoApprove,
            thresholdAmount: input.thresholdAmount ?? null,
            currency: input.currency ?? null,
            requiredPermission: input.requiredPermission ?? null,
            isActive: input.isActive,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'approval_policy.upserted',
          entityType: 'ApprovalPolicy',
          entityId: saved.id,
          after: {
            actionType: saved.actionType,
            executionClass: saved.executionClass,
            autoApprove: saved.autoApprove,
            thresholdAmount: saved.thresholdAmount?.toString() ?? null,
          },
        });
        return saved;
      });
      res.json({ data: { policy } });
    }),
  );

  // ── Policy simulation ──────────────────────────────────────────────────────

  router.get(
    '/simulate',
    requirePermission('approvals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = validateBody(
        z.object({ actionType: z.string().trim().min(1).max(100), amount: z.string().trim().optional() }),
        req.query,
      );
      const policies = await loadPolicies(deps.prisma, tenant.businessId);
      const decision = simulatePolicyWith(policies, query.actionType, query.amount);
      res.json({ data: { actionType: query.actionType, amount: query.amount ?? null, decision } });
    }),
  );

  // ── Approval requests ──────────────────────────────────────────────────────

  router.get(
    '/',
    requirePermission('approvals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = validateBody(
        z.object({
          status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'EXECUTED', 'FAILED']).optional(),
          actionType: z.string().trim().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
        req.query,
      );
      const where: Prisma.ApprovalRequestWhereInput = {
        businessId: tenant.businessId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.actionType ? { actionType: query.actionType } : {}),
      };
      const requests = await deps.prisma.approvalRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        include: { actions: { orderBy: { createdAt: 'asc' } } },
      });
      res.json({ data: requests });
    }),
  );

  router.get(
    '/:id',
    requirePermission('approvals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const approval = await deps.prisma.approvalRequest.findFirst({
        where: { id, businessId: tenant.businessId },
        include: { actions: { orderBy: { createdAt: 'asc' } } },
      });
      if (!approval) throw Errors.notFound('Approval request');
      res.json({ data: { approval } });
    }),
  );

  router.post(
    '/:id/decide',
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(
        z.object({
          decision: z.enum(['APPROVED', 'REJECTED']),
          note: z.string().trim().max(1000).optional(),
        }),
        req.body,
      );
      const outcome = await decideApproval(deps, tenant, id, input.decision, input.note);
      res.json({
        data: {
          approval: outcome.approval,
          attempted: outcome.attempted,
          executed: outcome.executed,
          ...(outcome.message ? { message: outcome.message } : {}),
        },
      });
    }),
  );

  return router;
}
