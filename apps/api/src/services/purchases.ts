import { Prisma, SYSTEM_ACCOUNTS } from '@yvonne/database';
import type { Bill, BillLine, Supplier, SupplierPayment } from '@yvonne/database';
import { Errors, dec, roundLedger } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { TenantContext } from '../types';
import { createJournalEntry, findSystemAccount } from './accounting';
import { nextDocumentNumber } from './numbering';
import { paymentAccountCode } from './expenses';
import { computeDocumentLines, type ComputedDocumentLine, type InvoiceLineInput } from './sales';

type Tx = Prisma.TransactionClient;

export interface CreateBillInput {
  supplierId: string;
  billNumber?: string;
  supplierInvoiceNumber?: string;
  issueDate: string;
  dueDate: string;
  currency?: string;
  exchangeRate: string;
  lines: InvoiceLineInput[];
  notes?: string;
  documentId?: string;
  saveAsDraft: boolean;
  idempotencyKey?: string;
}

export type BillWithRelations = Bill & { lines: BillLine[]; supplier: Supplier };

export async function createBill(tx: Tx, tenant: TenantContext, input: CreateBillInput): Promise<BillWithRelations> {
  if (!input.saveAsDraft && input.idempotencyKey) {
    const idemKey = `bill:${input.idempotencyKey}`;
    const journal = await tx.journalEntry.findFirst({ where: { businessId: tenant.businessId, idempotencyKey: idemKey } });
    if (journal && journal.sourceId) {
      const existing = await tx.bill.findFirst({ where: { id: journal.sourceId, businessId: tenant.businessId }, include: { lines: true, supplier: true } });
      if (existing) return existing;
    }
  }
  const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, businessId: tenant.businessId } });
  if (!supplier) throw Errors.notFound('Supplier');
  if (!supplier.isActive) throw Errors.unprocessable('This supplier is inactive', 'SUPPLIER_INACTIVE');

  if (input.documentId) {
    const document = await tx.document.findFirst({ where: { id: input.documentId, businessId: tenant.businessId } });
    if (!document) throw Errors.notFound('Document');
  }

  const computed = await computeDocumentLines(tx, tenant, input.lines, ['EXPENSE', 'ASSET']);
  const currency = (input.currency ?? supplier.currency ?? tenant.baseCurrency).toUpperCase();
  const exchangeRate = currency === tenant.baseCurrency ? '1' : input.exchangeRate;

  let billNumber = input.billNumber?.trim();
  if (billNumber) {
    const duplicate = await tx.bill.findFirst({ where: { businessId: tenant.businessId, billNumber, status: { not: 'VOID' } } });
    if (duplicate) throw Errors.conflict(`Bill number ${billNumber} is already used by another bill`, { code: 'DUPLICATE_NUMBER' });
  } else {
    billNumber = await nextDocumentNumber(tx, tenant.businessId, 'bill');
  }

  let bill = await tx.bill.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      supplierId: supplier.id,
      billNumber,
      supplierInvoiceNumber: input.supplierInvoiceNumber ?? null,
      issueDate: new Date(`${input.issueDate}T00:00:00.000Z`),
      dueDate: new Date(`${input.dueDate}T00:00:00.000Z`),
      currency,
      exchangeRate,
      subtotal: computed.subtotal,
      taxAmount: computed.taxAmount,
      total: computed.total,
      amountPaid: '0',
      status: 'DRAFT',
      notes: input.notes ?? null,
      documentId: input.documentId ?? null,
      createdById: tenant.userId ?? tenant.actorId,
      lines: { create: computed.lines.map((l) => ({ ...l })) },
    },
    include: { lines: true, supplier: true },
  });

  if (input.documentId) {
    await tx.attachment.create({ data: { documentId: input.documentId, businessId: tenant.businessId, entityType: 'Bill', entityId: bill.id } });
  }

  if (!input.saveAsDraft) {
    bill = await enterBillInTx(tx, tenant, bill, computed, input.idempotencyKey ? `bill:${input.idempotencyKey}` : `bill:${bill.id}`);
  }

  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: input.saveAsDraft ? 'bill.created' : 'bill.entered',
    entityType: 'Bill',
    entityId: bill.id,
    after: { billNumber, supplierId: supplier.id, total: bill.total.toString(), currency, status: bill.status, journalEntryId: bill.journalEntryId },
  });
  return bill;
}

async function enterBillInTx(
  tx: Tx,
  tenant: TenantContext,
  bill: BillWithRelations,
  precomputed: { lines: ComputedDocumentLine[]; subtotal: Prisma.Decimal; taxAmount: Prisma.Decimal; total: Prisma.Decimal } | null,
  idempotencyKey: string,
): Promise<BillWithRelations> {
  if (bill.status !== 'DRAFT') {
    if (bill.status === 'VOID') throw Errors.conflict('A voided bill cannot be entered', { code: 'INVALID_STATE' });
    return bill;
  }
  const computed =
    precomputed ??
    (await computeDocumentLines(
      tx,
      tenant,
      bill.lines.map((l) => ({ accountId: l.accountId, description: l.description, quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString(), taxRate: l.taxRate.toString() })),
      ['EXPENSE', 'ASSET'],
    ));
  const ap = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.AP);
  const inputVat = computed.taxAmount.gt(0) ? await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.INPUT_VAT) : null;

  const lines: Array<{ accountId: string; description: string; debit?: string; credit?: string; supplierId?: string }> = [];
  for (const line of computed.lines) {
    lines.push({ accountId: line.accountId, description: line.description, debit: line.netAmount.toFixed(4), supplierId: bill.supplierId });
  }
  if (inputVat && computed.taxAmount.gt(0)) {
    lines.push({ accountId: inputVat.id, description: `Input VAT - Bill ${bill.billNumber}`, debit: computed.taxAmount.toFixed(4), supplierId: bill.supplierId });
  }
  lines.push({ accountId: ap.id, description: `Bill ${bill.billNumber} - ${bill.supplier.name}`, credit: computed.total.toFixed(4), supplierId: bill.supplierId });

  const journal = await createJournalEntry(tx, {
    tenant,
    date: bill.issueDate.toISOString().slice(0, 10),
    description: `Bill ${bill.billNumber} - ${bill.supplier.name}`.slice(0, 500),
    reference: bill.supplierInvoiceNumber ?? bill.billNumber,
    currency: bill.currency,
    exchangeRate: bill.exchangeRate.toString(),
    lines,
    source: 'BILL',
    sourceType: 'Bill',
    sourceId: bill.id,
    posted: true,
    idempotencyKey,
    actorId: tenant.actorId,
  });

  return tx.bill.update({
    where: { id: bill.id },
    data: { status: 'ENTERED', journalEntryId: journal.id },
    include: { lines: true, supplier: true },
  });
}

export async function enterBill(tx: Tx, tenant: TenantContext, billId: string): Promise<BillWithRelations> {
  const bill = await tx.bill.findFirst({ where: { id: billId, businessId: tenant.businessId }, include: { lines: true, supplier: true } });
  if (!bill) throw Errors.notFound('Bill');
  if (bill.status !== 'DRAFT') {
    if (bill.status === 'VOID') throw Errors.conflict('A voided bill cannot be entered', { code: 'INVALID_STATE' });
    return bill;
  }
  const entered = await enterBillInTx(tx, tenant, bill, null, `bill:${bill.id}`);
  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'bill.entered',
    entityType: 'Bill',
    entityId: bill.id,
    before: { status: 'DRAFT' },
    after: { status: entered.status, journalEntryId: entered.journalEntryId },
  });
  return entered;
}

export interface RecordSupplierPaymentInput {
  billId?: string;
  amount: string;
  date: string;
  method: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CARD' | 'CHEQUE' | 'OTHER';
  reference?: string;
  bankAccountId?: string;
  paymentAccountId?: string;
  idempotencyKey?: string;
}

export type SupplierPaymentWithBill = SupplierPayment & { bill: Bill | null };

export async function recordSupplierPayment(tx: Tx, tenant: TenantContext, input: RecordSupplierPaymentInput): Promise<SupplierPaymentWithBill> {
  if (!input.billId) {
    throw Errors.unprocessable('billId is required: supplier payments must be allocated to an entered bill', 'BILL_REQUIRED');
  }
  const idemKey = input.idempotencyKey ? `supplier-payment:${input.idempotencyKey}` : null;
  if (idemKey) {
    const existingJournal = await tx.journalEntry.findFirst({ where: { businessId: tenant.businessId, idempotencyKey: idemKey } });
    if (existingJournal) {
      const existingPayment = await tx.supplierPayment.findFirst({ where: { journalEntryId: existingJournal.id, businessId: tenant.businessId }, include: { bill: true } });
      if (existingPayment) return existingPayment;
    }
  }
  const bill = await tx.bill.findFirst({ where: { id: input.billId, businessId: tenant.businessId }, include: { supplier: true } });
  if (!bill) throw Errors.notFound('Bill');
  if (bill.status === 'DRAFT') throw Errors.unprocessable('This bill is still a draft. Enter it before recording a payment.', 'BILL_NOT_ENTERED');
  if (bill.status === 'VOID') throw Errors.unprocessable('A voided bill cannot be paid', 'BILL_VOID');
  if (bill.status === 'PAID') throw Errors.unprocessable(`Bill ${bill.billNumber} is already fully paid`, 'BILL_ALREADY_PAID');
  if (bill.status !== 'ENTERED' && bill.status !== 'PARTIALLY_PAID') {
    throw Errors.unprocessable(`Bill ${bill.billNumber} cannot be paid in status ${bill.status}`, 'INVALID_STATE');
  }
  const amount = roundLedger(input.amount);
  if (amount.lte(0)) throw Errors.unprocessable('Payment amount must be greater than zero', 'INVALID_AMOUNT');
  const outstanding = roundLedger(dec(bill.total).minus(dec(bill.amountPaid)));
  if (amount.gt(outstanding)) {
    throw Errors.unprocessable(
      `Payment of ${amount.toFixed(2)} exceeds the outstanding balance of ${outstanding.toFixed(2)} ${bill.currency} on bill ${bill.billNumber}`,
      'OVERPAYMENT',
      { outstanding: outstanding.toFixed(4), amount: amount.toFixed(4) },
    );
  }

  let paymentAccountId: string;
  if (input.bankAccountId) {
    const bankAccount = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, businessId: tenant.businessId } });
    if (!bankAccount) throw Errors.notFound('Bank account');
    paymentAccountId = bankAccount.glAccountId;
  } else if (input.paymentAccountId) {
    const account = await tx.account.findFirst({ where: { id: input.paymentAccountId, businessId: tenant.businessId } });
    if (!account) throw Errors.unprocessable('Payment account not found in this business', 'ACCOUNT_NOT_FOUND');
    if (account.type !== 'ASSET' || !account.isActive) throw Errors.unprocessable('Payment account must be an active asset account', 'INVALID_PAYMENT_ACCOUNT');
    paymentAccountId = account.id;
  } else {
    paymentAccountId = (await findSystemAccount(tx, tenant.businessId, paymentAccountCode(input.method))).id;
  }
  const ap = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.AP);
  const paymentNumber = await nextDocumentNumber(tx, tenant.businessId, 'supplier_payment');

  const payment = await tx.supplierPayment.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      supplierId: bill.supplierId,
      billId: bill.id,
      paymentNumber,
      date: new Date(`${input.date}T00:00:00.000Z`),
      amount: amount.toFixed(4),
      currency: bill.currency,
      exchangeRate: bill.exchangeRate,
      method: input.method,
      reference: input.reference ?? null,
      bankAccountId: input.bankAccountId ?? null,
      createdById: tenant.userId ?? tenant.actorId,
    },
  });

  const journal = await createJournalEntry(tx, {
    tenant,
    date: input.date,
    description: `Supplier payment ${paymentNumber} - ${bill.supplier.name} (bill ${bill.billNumber})`.slice(0, 500),
    reference: input.reference ?? paymentNumber,
    currency: bill.currency,
    exchangeRate: bill.exchangeRate.toString(),
    lines: [
      { accountId: ap.id, description: `Settlement of bill ${bill.billNumber}`, debit: amount.toFixed(4), supplierId: bill.supplierId },
      { accountId: paymentAccountId, description: `Supplier payment - ${bill.supplier.name}`, credit: amount.toFixed(4), supplierId: bill.supplierId },
    ],
    source: 'SUPPLIER_PAYMENT',
    sourceType: 'SupplierPayment',
    sourceId: payment.id,
    posted: true,
    idempotencyKey: idemKey ?? `supplier-payment:${payment.id}`,
    actorId: tenant.actorId,
  });

  const updatedPayment = await tx.supplierPayment.update({ where: { id: payment.id }, data: { journalEntryId: journal.id }, include: { bill: true } });
  const newPaid = roundLedger(dec(bill.amountPaid).plus(amount));
  const status = newPaid.gte(dec(bill.total)) ? 'PAID' : 'PARTIALLY_PAID';
  await tx.bill.update({ where: { id: bill.id }, data: { amountPaid: newPaid.toFixed(4), status } });

  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'payment.supplier_recorded',
    entityType: 'SupplierPayment',
    entityId: payment.id,
    after: { paymentNumber, billId: bill.id, amount: amount.toFixed(4), currency: bill.currency, journalEntryId: journal.id, billStatus: status },
  });
  return updatedPayment;
}
