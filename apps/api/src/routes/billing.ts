import { Router, type Request, type Response } from 'express';
import { Errors } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { changeSubscriptionSchema } from '@yvonne/validation';

export function createBillingRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Plans ──────────────────────────────────────────────────────────────────

  router.get(
    '/billing/plans',
    requirePermission('billing:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const plans = await deps.prisma.subscriptionPlan.findMany({
        orderBy: { sortOrder: 'asc' },
      });
      res.json({ data: plans });
    }),
  );

  // ── Subscription (current for organization) ─────────────────────────────────

  router.get(
    '/billing/subscription',
    requirePermission('billing:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const subscription = await deps.prisma.subscription.findUnique({
        where: { organizationId: tenant.organizationId },
        include: { plan: true },
      });
      const usage = await deps.prisma.usageRecord.findMany({
        where: { organizationId: tenant.organizationId },
        orderBy: { recordedAt: 'desc' },
        take: 100,
      });
      res.json({ data: { subscription: subscription ?? null, usage } });
    }),
  );

  router.post(
    '/billing/subscription',
    requirePermission('billing:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(changeSubscriptionSchema, req.body);
      const subscription = await deps.prisma.subscription.findUnique({
        where: { organizationId: tenant.organizationId },
        include: { plan: true },
      });
      if (subscription) {
        throw Errors.conflict('You already have a subscription. To change plans, contact support for the upgrade flow.', {
          code: 'ALREADY_SUBSCRIBED',
        });
      }
      const plan = await deps.prisma.subscriptionPlan.findFirst({
        where: { code: input.planCode, isActive: true },
      });
      if (!plan) throw Errors.notFound('Subscription plan', input.planCode);
      const now = new Date();
      const trialEnds = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
      const created = await deps.prisma.subscription.create({
        data: {
          organizationId: tenant.organizationId,
          planId: plan.id,
          status: 'TRIALING',
          billingCycle: input.billingCycle,
          trialEndsAt: trialEnds,
          currentPeriodStart: now,
          currentPeriodEnd: trialEnds,
        },
        include: { plan: true },
      });
      await recordAudit(deps.prisma, {
        organizationId: tenant.organizationId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'subscription.started',
        entityType: 'Subscription',
        entityId: created.id,
        after: { status: created.status, planCode: plan.code },
      });
      res.status(201).json({ data: { subscription: created } });
    }),
  );

  // ── Usage ──────────────────────────────────────────────────────────────────

  router.get(
    '/billing/usage',
    requirePermission('billing:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const usage = await deps.prisma.usageRecord.findMany({
        where: { organizationId: tenant.organizationId },
        orderBy: { recordedAt: 'desc' },
      });
      res.json({ data: usage });
    }),
  );

  // ── Payment Records ─────────────────────────────────────────────────────────

  router.get(
    '/billing/payments',
    requirePermission('billing:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const payments = await deps.prisma.paymentRecord.findMany({
        where: { organizationId: tenant.organizationId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ data: payments });
    }),
  );

  return router;
}
