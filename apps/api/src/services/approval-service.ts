import type { Prisma } from '@yvonne/database';
import { evaluateActionPolicy, getActionDefinition, hasPermission, type ExecutionClass, type PolicyLike } from '@yvonne/permissions';
import { Errors, dec } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { AppDeps, TenantContext } from '../types';
import { closePeriod, postJournalEntry } from './accounting';
import { postApprovedPayrollRun } from './payroll';
import { postExpense } from './expenses';
import { sendApprovedEmail } from './email-send';

export function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

export interface CreateApprovalInput {
  actionType: string;
  title: string;
  description: string;
  reason?: string | null;
  amount?: string | number | null;
  currency?: string | null;
  payload: Record<string, unknown>;
  evidence?: Record<string, unknown> | null;
  expiresAt?: Date | null;
  requestedById?: string;
  requestedByType?: 'USER' | 'AGENT' | 'SYSTEM' | 'API_TOKEN';
  requestedByAgent?: string | null;
}

/** Load active policies shaped for the pure policy evaluator. */
export async function loadPolicies(db: Pick<Prisma.TransactionClient, 'approvalPolicy'>, businessId: string): Promise<PolicyLike[]> {
  const rows = await db.approvalPolicy.findMany({ where: { businessId, isActive: true } });
  return rows.map((p) => ({
    actionType: p.actionType,
    executionClass: p.executionClass as ExecutionClass,
    autoApprove: p.autoApprove,
    thresholdAmount: p.thresholdAmount ? p.thresholdAmount.toString() : null,
    isActive: p.isActive,
  }));
}

export function simulatePolicyWith(policies: PolicyLike[], actionType: string, amount?: string) {
  return evaluateActionPolicy(actionType, { amount: amount ?? null, policies });
}

export async function simulatePolicy(
  db: Pick<Prisma.TransactionClient, 'approvalPolicy'>,
  businessId: string,
  actionType: string,
  amount?: string,
) {
  return simulatePolicyWith(await loadPolicies(db, businessId), actionType, amount);
}

/**
 * Persist an approval request. Used by API routes, the assistant runtime hooks
 * and integration flows. Execution class is copied from the active policy (or
 * the action catalogue fallback) so the record is self-describing.
 */
export async function createApprovalRequest(db: Prisma.TransactionClient | AppDeps['prisma'], tenant: TenantContext, input: CreateApprovalInput) {
  const policy = await db.approvalPolicy.findFirst({ where: { businessId: tenant.businessId, actionType: input.actionType, isActive: true } });
  const definition = getActionDefinition(input.actionType);
  const executionClass: ExecutionClass = (policy?.executionClass as ExecutionClass | undefined) ?? definition?.executionClass ?? 'B';
  const created = await db.approvalRequest.create({
    data: {
      businessId: tenant.businessId,
      actionType: input.actionType,
      title: input.title.slice(0, 160),
      description: input.description.slice(0, 2000),
      reason: input.reason ?? null,
      amount: input.amount === undefined || input.amount === null || input.amount === '' ? null : dec(input.amount).toFixed(4),
      currency: (input.currency ?? tenant.baseCurrency).toUpperCase(),
      payload: toJson(input.payload),
      evidence: input.evidence ? toJson(input.evidence) : undefined,
      executionClass,
      status: 'PENDING',
      requestedById: input.requestedById ?? tenant.actorId,
      requestedByType: input.requestedByType ?? tenant.actorType,
      requestedByAgent: input.requestedByAgent ?? null,
      expiresAt: input.expiresAt ?? null,
    },
  });
  await db.approvalAction.create({
    data: { approvalRequestId: created.id, actorId: tenant.actorId, actorType: tenant.actorType, action: 'SUBMITTED', comment: null },
  });
  await recordAudit(db, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'approval.requested',
    entityType: 'ApprovalRequest',
    entityId: created.id,
    after: { actionType: created.actionType, executionClass, status: created.status, amount: created.amount?.toString() ?? null },
  });
  return created;
}

export interface ApprovalExecutionOutcome {
  approval: Awaited<ReturnType<AppDeps['prisma']['approvalRequest']['update']>>;
  attempted: boolean;
  executed: boolean;
  message?: string;
}

async function runExecutor(deps: AppDeps, tenant: TenantContext, approval: { id: string; actionType: string; payload: unknown }): Promise<{ attempted: boolean; result?: unknown; message?: string }> {
  const payload = (approval.payload ?? {}) as Record<string, unknown>;
  switch (approval.actionType) {
    case 'journal.post': {
      const journalId = typeof payload.journalId === 'string' ? payload.journalId : '';
      if (!journalId) throw Errors.unprocessable('Approval payload is missing journalId', 'INVALID_APPROVAL_PAYLOAD');
      await deps.prisma.$transaction(async (tx) => {
        const entry = await postJournalEntry(tx, tenant, journalId);
        await tx.journalEntry.update({ where: { id: entry.id }, data: { approvedById: tenant.actorId } });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: 'USER',
          actorId: tenant.actorId,
          action: 'journal.posted',
          entityType: 'JournalEntry',
          entityId: entry.id,
          after: { entryNumber: entry.entryNumber, status: 'POSTED', approvalRequestId: approval.id },
        });
      });
      return { attempted: true, message: `Journal ${journalId} posted.` };
    }
    case 'period.close': {
      const periodId = typeof payload.periodId === 'string' ? payload.periodId : '';
      if (!periodId) throw Errors.unprocessable('Approval payload is missing periodId', 'INVALID_APPROVAL_PAYLOAD');
      await deps.prisma.$transaction(async (tx) => {
        const period = await closePeriod(tx, tenant, periodId);
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: 'USER',
          actorId: tenant.actorId,
          action: 'period.closed',
          entityType: 'AccountingPeriod',
          entityId: period.id,
          after: { name: period.name, status: period.status, approvalRequestId: approval.id },
        });
      });
      return { attempted: true, message: `Period ${periodId} closed.` };
    }
    case 'payroll.approve': {
      const payrollRunId = typeof payload.payrollRunId === 'string' ? payload.payrollRunId : '';
      if (!payrollRunId) throw Errors.unprocessable('Approval payload is missing payrollRunId', 'INVALID_APPROVAL_PAYLOAD');
      const run = await postApprovedPayrollRun(deps, tenant, payrollRunId, approval.id);
      return { attempted: true, result: { payrollRunId: run.id, runNumber: run.runNumber, journalEntryId: run.journalEntryId }, message: `Payroll run ${run.runNumber} approved and posted.` };
    }
    case 'expense.post': {
      const expenseId = typeof payload.expenseId === 'string' ? payload.expenseId : '';
      if (!expenseId) throw Errors.unprocessable('Approval payload is missing expenseId', 'INVALID_APPROVAL_PAYLOAD');
      const expense = await postExpense(deps, tenant, expenseId, approval.id);
      return { attempted: true, result: { expenseId: expense.id, journalEntryId: expense.journalEntryId }, message: `Expense ${expense.expenseNumber} posted.` };
    }
    case 'email.send': {
      const sent = await sendApprovedEmail(deps, tenant, payload, approval.id);
      return { attempted: true, result: sent, message: `Email sent to ${sent.to}.` };
    }
    default:
      return {
        attempted: false,
        message: 'No automated executor is registered for this action type. The approval decision has been recorded for follow-up.',
      };
  }
}

/**
 * Approve or reject a pending request. Class C and failed-policy B actions only
 * ever reach this human-decision endpoint; an agent runtime has no path here.
 */
export async function decideApproval(
  deps: AppDeps,
  tenant: TenantContext,
  approvalId: string,
  decision: 'APPROVED' | 'REJECTED',
  note?: string,
): Promise<ApprovalExecutionOutcome> {
  if (!tenant.userId) {
    throw Errors.forbidden('API tokens cannot approve approval requests');
  }
  const approval = await deps.prisma.approvalRequest.findFirst({ where: { id: approvalId, businessId: tenant.businessId } });
  if (!approval) throw Errors.notFound('Approval request');
  if (approval.status !== 'PENDING') {
    throw Errors.conflict(`Approval request is ${approval.status} and can no longer be decided`, { code: 'INVALID_STATE', status: approval.status });
  }
  if (approval.expiresAt && approval.expiresAt.getTime() <= Date.now()) {
    await deps.prisma.approvalRequest.update({ where: { id: approval.id }, data: { status: 'EXPIRED' } });
    throw Errors.conflict('Approval request has expired', { code: 'APPROVAL_EXPIRED' });
  }
  if (approval.requestedById === tenant.actorId) {
    throw Errors.forbidden(
      'You cannot approve or reject your own request' + (approval.requestedByType === 'AGENT' ? ' (including requests Yvonne prepared for you)' : ''),
      { code: 'SELF_APPROVAL_FORBIDDEN' },
    );
  }
  const definition = getActionDefinition(approval.actionType);
  const requiredPermission = definition?.permission ?? 'approvals:decide';
  if (!hasPermission(tenant.grants, requiredPermission)) {
    throw Errors.forbidden(`Approving this action requires the "${requiredPermission}" permission`, { requiredPermission });
  }

  const decided = await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.approvalRequest.update({
      where: { id: approval.id },
      data: {
        status: decision,
        approverId: tenant.actorId,
        decisionNote: note ?? null,
        decidedAt: new Date(),
      },
    });
    await tx.approvalAction.create({
      data: { approvalRequestId: approval.id, actorId: tenant.actorId, actorType: tenant.actorType, action: decision, comment: note ?? null },
    });
    await recordAudit(tx, {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      actorType: tenant.actorType,
      actorId: tenant.actorId,
      action: decision === 'APPROVED' ? 'approval.approved' : 'approval.rejected',
      entityType: 'ApprovalRequest',
      entityId: approval.id,
      before: { status: 'PENDING' },
      after: { status: decision, note: note ?? null },
    });
    return updated;
  });

  if (decision === 'REJECTED') {
    return { approval: decided, attempted: false, executed: false };
  }

  try {
    const outcome = await runExecutor(deps, tenant, { id: approval.id, actionType: approval.actionType, payload: approval.payload });
    if (!outcome.attempted) {
      return { approval: decided, attempted: false, executed: false, message: outcome.message };
    }
    const executed = await deps.prisma.$transaction(async (tx) => {
      const updated = await tx.approvalRequest.update({
        where: { id: approval.id },
        data: { status: 'EXECUTED', executedAt: new Date(), executionError: null, evidence: toJson({ ...((approval.evidence as Record<string, unknown> | null) ?? {}), executionResult: outcome.result ?? null }) },
      });
      await tx.approvalAction.create({
        data: { approvalRequestId: approval.id, actorId: tenant.actorId, actorType: tenant.actorType, action: 'EXECUTED', comment: outcome.message ?? null },
      });
      await recordAudit(tx, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'approval.executed',
        entityType: 'ApprovalRequest',
        entityId: approval.id,
        after: { status: 'EXECUTED', result: outcome.result ?? null },
      });
      return updated;
    });
    return { approval: executed, attempted: true, executed: true, message: outcome.message };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Approval execution failed';
    const failed = await deps.prisma.$transaction(async (tx) => {
      const updated = await tx.approvalRequest.update({
        where: { id: approval.id },
        data: { status: 'FAILED', executionError: message.slice(0, 1000) },
      });
      await tx.approvalAction.create({
        data: { approvalRequestId: approval.id, actorId: tenant.actorId, actorType: tenant.actorType, action: 'FAILED', comment: message.slice(0, 500) },
      });
      await recordAudit(tx, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'approval.execution_failed',
        entityType: 'ApprovalRequest',
        entityId: approval.id,
        after: { status: 'FAILED', error: message.slice(0, 500) },
      });
      return updated;
    });
    return { approval: failed, attempted: true, executed: false, message };
  }
}
