import { Prisma, type Expense, type PrismaClient } from '@yvonne/database';
import { SYSTEM_ACCOUNTS } from '@yvonne/database';
import { Errors, dec, roundLedger } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { AppDeps, TenantContext } from '../types';
import { createJournalEntry, findSystemAccount } from './accounting';
import { nextDocumentNumber } from './numbering';

type Tx = Prisma.TransactionClient;

export function paymentAccountCode(method: string): string {
  switch (method) {
    case 'CASH':
      return SYSTEM_ACCOUNTS.CASH;
    case 'BANK_TRANSFER':
    case 'CARD':
    case 'CHEQUE':
    case 'MOBILE_MONEY':
      return SYSTEM_ACCOUNTS.BANK;
    default:
      return SYSTEM_ACCOUNTS.CASH;
  }
}

export interface CreateExpenseInput {
  supplierId?: string;
  categoryAccountId: string;
  date: string;
  description: string;
  amount: string;
  taxAmount: string;
  currency?: string;
  exchangeRate: string;
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CARD' | 'CHEQUE' | 'OTHER';
  documentId?: string;
}

export async function createExpenseRecord(tx: Tx, tenant: TenantContext, input: CreateExpenseInput): Promise<Expense> {
  const category = await tx.account.findFirst({ where: { id: input.categoryAccountId, businessId: tenant.businessId } });
  if (!category) throw Errors.unprocessable('Category account not found in this business', 'ACCOUNT_NOT_FOUND');
  if (!category.isActive) throw Errors.unprocessable('Category account is inactive', 'ACCOUNT_INACTIVE');
  if (category.type !== 'EXPENSE' && category.type !== 'ASSET') {
    throw Errors.unprocessable('Expense category must be an expense or asset account', 'INVALID_EXPENSE_ACCOUNT');
  }
  if (input.supplierId) {
    const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, businessId: tenant.businessId } });
    if (!supplier) throw Errors.notFound('Supplier');
  }
  if (input.documentId) {
    const document = await tx.document.findFirst({ where: { id: input.documentId, businessId: tenant.businessId } });
    if (!document) throw Errors.notFound('Document');
  }
  const amount = roundLedger(input.amount);
  const taxAmount = roundLedger(input.taxAmount);
  const total = roundLedger(amount.plus(taxAmount));
  const expenseNumber = await nextDocumentNumber(tx, tenant.businessId, 'expense');
  const created = await tx.expense.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      supplierId: input.supplierId ?? null,
      categoryAccountId: category.id,
      expenseNumber,
      date: new Date(`${input.date}T00:00:00.000Z`),
      description: input.description,
      amount: amount.toFixed(4),
      taxAmount: taxAmount.toFixed(4),
      total: total.toFixed(4),
      currency: (input.currency ?? tenant.baseCurrency).toUpperCase(),
      exchangeRate: input.exchangeRate,
      paymentMethod: input.paymentMethod,
      status: 'DRAFT',
      documentId: input.documentId ?? null,
      createdById: tenant.userId ?? tenant.actorId,
    },
  });
  if (input.documentId) {
    await tx.attachment.create({ data: { documentId: input.documentId, businessId: tenant.businessId, entityType: 'Expense', entityId: created.id } });
  }
  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'expense.created',
    entityType: 'Expense',
    entityId: created.id,
    after: { expenseNumber, total: total.toFixed(4), status: 'DRAFT' },
  });
  return created;
}

/**
 * Post an expense to the ledger: Dr category (net), Dr Input VAT (if any),
 * Cr cash/bank payment account (gross). Idempotent for already-posted rows.
 */
export async function postExpense(
  deps: Pick<AppDeps, 'prisma'> | { prisma: PrismaClient },
  tenant: TenantContext,
  expenseId: string,
  approvalRequestId?: string,
): Promise<Expense> {
  return deps.prisma.$transaction(async (tx) => {
    const expense = await tx.expense.findFirst({ where: { id: expenseId, businessId: tenant.businessId } });
    if (!expense) throw Errors.notFound('Expense');
    if (expense.status === 'POSTED') return expense;
    if (expense.status === 'VOID') throw Errors.conflict('A voided expense cannot be posted', { code: 'INVALID_STATE' });

    const category = await tx.account.findFirst({ where: { id: expense.categoryAccountId, businessId: tenant.businessId } });
    if (!category) throw Errors.unprocessable('Expense category account is missing', 'ACCOUNT_NOT_FOUND');
    const paymentAccount = await findSystemAccount(tx, tenant.businessId, paymentAccountCode(expense.paymentMethod));
    const inputVat = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.INPUT_VAT);

    const amount = dec(expense.amount);
    const tax = dec(expense.taxAmount);
    const total = dec(expense.total);
    const lines = [
      { accountId: category.id, description: expense.description, debit: amount.toFixed(4), credit: '0', supplierId: expense.supplierId },
      ...(tax.gt(0) ? [{ accountId: inputVat.id, description: `Input VAT - ${expense.description}`, debit: tax.toFixed(4), credit: '0', supplierId: expense.supplierId }] : []),
      { accountId: paymentAccount.id, description: expense.description, debit: '0', credit: total.toFixed(4), supplierId: expense.supplierId },
    ];

    const journal = await createJournalEntry(tx, {
      tenant,
      date: expense.date.toISOString().slice(0, 10),
      description: `${expense.expenseNumber}: ${expense.description}`.slice(0, 500),
      reference: expense.expenseNumber,
      currency: expense.currency,
      exchangeRate: expense.exchangeRate.toString(),
      lines,
      source: 'EXPENSE',
      sourceType: 'Expense',
      sourceId: expense.id,
      posted: true,
      idempotencyKey: `expense:${expense.id}`,
      actorId: tenant.actorId,
    });

    const updated = await tx.expense.update({
      where: { id: expense.id },
      data: { status: 'POSTED', journalEntryId: journal.id, approvedById: tenant.actorId },
    });
    await recordAudit(tx, {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      actorType: tenant.actorType,
      actorId: tenant.actorId,
      action: 'expense.posted',
      entityType: 'Expense',
      entityId: expense.id,
      before: { status: expense.status },
      after: { status: 'POSTED', journalEntryId: journal.id, approvalRequestId: approvalRequestId ?? null },
      metadata: { journalEntryId: journal.id },
    });
    return updated;
  });
}
