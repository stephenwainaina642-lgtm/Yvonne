import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { Errors, dec, parseDateOnly, roundLedger } from '@yvonne/shared';
import { createExpenseSchema, expenseListQuerySchema, idSchema } from '@yvonne/validation';
import { evaluateActionPolicy, hasPermission } from '@yvonne/permissions';
import { recordAudit } from '../lib/audit';
import { pageMeta, parse, skipTake } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps, TenantContext } from '../types';
import { createApprovalRequest, loadPolicies } from '../services/approval-service';
import { createExpenseRecord, postExpense } from '../services/expenses';

/**
 * Submit an expense for posting under the `expense.post` class B policy.
 * Auto-posts when the active policy allows it; otherwise creates a human approval request.
 */
export async function submitExpenseForPosting(
  deps: AppDeps,
  tenant: TenantContext,
  expenseId: string,
): Promise<
  | { posted: true; expense: Awaited<ReturnType<typeof postExpense>> }
  | { posted: false; approvalRequest: Awaited<ReturnType<typeof createApprovalRequest>> }
> {
  if (!hasPermission(tenant.grants, 'expenses:create')) {
    throw Errors.forbidden('Submitting an expense requires the "expenses:create" permission', { requiredPermission: 'expenses:create' });
  }
  const expense = await deps.prisma.expense.findFirst({ where: { id: expenseId, businessId: tenant.businessId } });
  if (!expense) throw Errors.notFound('Expense');
  if (expense.status === 'POSTED') return { posted: true, expense };
  if (expense.status === 'VOID') throw Errors.conflict('A voided expense cannot be submitted', { code: 'INVALID_STATE' });

  const policies = await loadPolicies(deps.prisma, tenant.businessId);
  const baseAmount = roundLedger(dec(expense.total).times(dec(expense.exchangeRate)));
  const decision = evaluateActionPolicy('expense.post', {
    amount: baseAmount.toFixed(4),
    policies: policies.filter((p) => p.actionType === 'expense.post'),
  });
  if (decision === 'AUTO') {
    const posted = await postExpense(deps, tenant, expense.id);
    return { posted: true, expense: posted };
  }
  const approval = await deps.prisma.$transaction(async (tx) => {
    await tx.expense.update({ where: { id: expense.id }, data: { status: 'APPROVED' } });
    return createApprovalRequest(tx, tenant, {
      actionType: 'expense.post',
      title: `Post expense ${expense.expenseNumber}`,
      description: `Approval requested to post expense ${expense.expenseNumber} (${expense.description}) for ${expense.total.toString()} ${expense.currency}. Posting debits the expense category and credits cash/bank.`,
      amount: baseAmount.toFixed(4),
      currency: tenant.baseCurrency,
      payload: { expenseId: expense.id },
      evidence: { expenseNumber: expense.expenseNumber, description: expense.description, total: expense.total.toString(), currency: expense.currency },
      requestedById: tenant.userId ?? tenant.actorId,
      requestedByType: tenant.actorType,
    });
  });
  return { posted: false, approvalRequest: approval };
}

export function createExpensesRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/expenses',
    requirePermission('expenses:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(expenseListQuerySchema, req.query);
      const where: Prisma.ExpenseWhereInput = {
        businessId: tenant.businessId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.from || query.to
          ? { date: { ...(query.from ? { gte: parseDateOnly(query.from) } : {}), ...(query.to ? { lte: parseDateOnly(query.to) } : {}) } }
          : {}),
      };
      const [total, expenses] = await Promise.all([
        deps.prisma.expense.count({ where }),
        deps.prisma.expense.findMany({
          where,
          include: {
            supplier: { select: { id: true, name: true } },
            categoryAccount: { select: { id: true, code: true, name: true } },
          },
          orderBy: [{ date: query.order }, { createdAt: query.order }],
          ...skipTake(query.page, query.pageSize),
        }),
      ]);
      res.json({ data: { expenses }, meta: pageMeta(total, query.page, query.pageSize) });
    }),
  );

  router.get(
    '/expenses/:expenseId',
    requirePermission('expenses:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const expense = await deps.prisma.expense.findFirst({
        where: { id: idSchema.parse(req.params.expenseId), businessId: tenant.businessId },
        include: {
          supplier: true,
          categoryAccount: { select: { id: true, code: true, name: true } },
        },
      });
      if (!expense) throw Errors.notFound('Expense');
      res.json({ data: { expense } });
    }),
  );

  router.post(
    '/expenses',
    requirePermission('expenses:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createExpenseSchema, req.body);
      if (input.currency && input.currency !== tenant.baseCurrency && input.exchangeRate === '1') {
        throw Errors.unprocessable(`A foreign-currency expense in ${input.currency} requires an explicit exchangeRate`, 'EXCHANGE_RATE_REQUIRED');
      }
      const expense = await deps.prisma.$transaction((tx) =>
        createExpenseRecord(tx, tenant, {
          supplierId: input.supplierId,
          categoryAccountId: input.categoryAccountId,
          date: input.date,
          description: input.description,
          amount: input.amount,
          taxAmount: input.taxAmount,
          currency: input.currency,
          exchangeRate: input.exchangeRate,
          paymentMethod: input.paymentMethod,
          documentId: input.documentId,
        }),
      );
      if (!input.submit) {
        res.status(201).json({ data: { expense, status: 'DRAFT' } });
        return;
      }
      const outcome = await submitExpenseForPosting(deps, tenant, expense.id);
      const fresh = await deps.prisma.expense.findUniqueOrThrow({ where: { id: expense.id } });
      res.status(201).json({
        data: {
          expense: fresh,
          posted: outcome.posted,
          status: outcome.posted ? 'POSTED' : 'PENDING_APPROVAL',
          ...(outcome.posted ? {} : { approvalRequest: outcome.approvalRequest }),
        },
      });
    }),
  );

  router.post(
    '/expenses/:expenseId/submit',
    requirePermission('expenses:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const expenseId = idSchema.parse(req.params.expenseId);
      const outcome = await submitExpenseForPosting(deps, tenant, expenseId);
      const fresh = await deps.prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
      res.status(outcome.posted ? 200 : 202).json({
        data: {
          expense: fresh,
          posted: outcome.posted,
          status: outcome.posted ? 'POSTED' : 'PENDING_APPROVAL',
          ...(outcome.posted ? {} : { approvalRequest: outcome.approvalRequest }),
        },
      });
    }),
  );

  // Quick "approve & post" endpoint: a user with expenses:approve (and approver rights) can decide
  // the pending expense.post approval request directly from the expense screen.
  router.post(
    '/expenses/:expenseId/approve',
    requirePermission('expenses:approve'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const expenseId = idSchema.parse(req.params.expenseId);
      const expense = await deps.prisma.expense.findFirst({ where: { id: expenseId, businessId: tenant.businessId } });
      if (!expense) throw Errors.notFound('Expense');
      if (expense.status === 'POSTED') {
        res.json({ data: { expense, status: 'POSTED' } });
        return;
      }
      if (expense.status === 'VOID') throw Errors.conflict('A voided expense cannot be approved', { code: 'INVALID_STATE' });
      const pending = await deps.prisma.approvalRequest.findMany({
        where: { businessId: tenant.businessId, actionType: 'expense.post', status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const approval = pending.find((a) => (a.payload as Record<string, unknown> | null)?.expenseId === expenseId);
      if (!approval) {
        throw Errors.unprocessable('This expense has no pending approval request. Submit it for approval first.', 'NO_PENDING_APPROVAL');
      }
      const { decideApproval } = await import('../services/approval-service');
      const outcome = await decideApproval(deps, tenant, approval.id, 'APPROVED', 'Approved from expense screen');
      const fresh = await deps.prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
      res.json({ data: { expense: fresh, approval: outcome.approval, executed: outcome.executed } });
    }),
  );

  return router;
}
