import { Prisma, SYSTEM_ACCOUNTS } from '@yvonne/database';
import type { Customer, Invoice, InvoiceLine, CustomerPayment } from '@yvonne/database';
import { Errors, dec, roundLedger, percentOf } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { TenantContext } from '../types';
import { createJournalEntry, findSystemAccount } from './accounting';
import { nextDocumentNumber } from './numbering';
import { paymentAccountCode } from './expenses';

type Tx = Prisma.TransactionClient;

export interface InvoiceLineInput {
  accountId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

export interface ComputedDocumentLine {
  accountId: string;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  netAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  grossAmount: Prisma.Decimal;
  sortOrder: number;
}

function dbDecimal(value: Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value.toFixed(4));
}

/** Validate accounts and compute net/tax/gross per line deterministically. */
export async function computeDocumentLines(
  tx: Tx,
  tenant: TenantContext,
  lines: InvoiceLineInput[],
  allowedTypes: Array<'INCOME' | 'EXPENSE' | 'ASSET' | 'LIABILITY' | 'EQUITY'>,
): Promise<{ lines: ComputedDocumentLine[]; subtotal: Prisma.Decimal; taxAmount: Prisma.Decimal; total: Prisma.Decimal }> {
  const computed: ComputedDocumentLine[] = [];
  for (const [index, line] of lines.entries()) {
    const account = await tx.account.findFirst({ where: { id: line.accountId, businessId: tenant.businessId } });
    if (!account) throw Errors.unprocessable(`Line ${index + 1}: account not found in this business`, 'ACCOUNT_NOT_FOUND');
    if (!account.isActive) throw Errors.unprocessable(`Line ${index + 1}: account ${account.code} (${account.name}) is inactive`, 'ACCOUNT_INACTIVE');
    if (!allowedTypes.includes(account.type)) {
      throw Errors.unprocessable(
        `Line ${index + 1}: account ${account.code} (${account.name}) is ${account.type}. Use ${allowedTypes.join(' or ')} accounts for this document.`,
        'INVALID_LINE_ACCOUNT',
      );
    }
    const quantity = dec(line.quantity);
    const unitPrice = dec(line.unitPrice);
    const taxRate = dec(line.taxRate);
    if (quantity.lte(0)) throw Errors.unprocessable(`Line ${index + 1}: quantity must be greater than zero`, 'INVALID_LINE_AMOUNT');
    if (unitPrice.lt(0)) throw Errors.unprocessable(`Line ${index + 1}: unit price cannot be negative`, 'INVALID_LINE_AMOUNT');
    const net = roundLedger(quantity.times(unitPrice));
    const tax = roundLedger(percentOf(net, taxRate));
    const gross = roundLedger(net.plus(tax));
    computed.push({
      accountId: account.id,
      description: line.description,
      quantity,
      unitPrice,
      taxRate,
      netAmount: dbDecimal(net),
      taxAmount: dbDecimal(tax),
      grossAmount: dbDecimal(gross),
      sortOrder: index,
    });
  }
  const subtotal = computed.reduce((acc, l) => acc.plus(l.netAmount), new Prisma.Decimal(0));
  const taxAmount = computed.reduce((acc, l) => acc.plus(l.taxAmount), new Prisma.Decimal(0));
  return {
    lines: computed,
    subtotal: dbDecimal(subtotal),
    taxAmount: dbDecimal(taxAmount),
    total: dbDecimal(subtotal.plus(taxAmount)),
  };
}

export interface CreateInvoiceInput {
  customerId: string;
  invoiceNumber?: string;
  issueDate: string;
  dueDate: string;
  currency?: string;
  exchangeRate: string;
  lines: InvoiceLineInput[];
  notes?: string;
  saveAsDraft: boolean;
  idempotencyKey?: string;
}

export type InvoiceWithRelations = Invoice & { lines: InvoiceLine[]; customer: Customer };

/** Create an invoice, posting its journal atomically when not saved as draft. */
export async function createInvoice(tx: Tx, tenant: TenantContext, input: CreateInvoiceInput): Promise<InvoiceWithRelations> {
  if (!input.saveAsDraft && input.idempotencyKey) {
    const idemKey = `invoice:${input.idempotencyKey}`;
    const journal = await tx.journalEntry.findFirst({ where: { businessId: tenant.businessId, idempotencyKey: idemKey }, include: { lines: true } });
    if (journal && journal.sourceId) {
      const existing = await tx.invoice.findFirst({ where: { id: journal.sourceId, businessId: tenant.businessId }, include: { lines: true, customer: true } });
      if (existing) return existing;
    }
  }

  const customer = await tx.customer.findFirst({ where: { id: input.customerId, businessId: tenant.businessId } });
  if (!customer) throw Errors.notFound('Customer');
  if (!customer.isActive) throw Errors.unprocessable('This customer is inactive', 'CUSTOMER_INACTIVE');

  const computed = await computeDocumentLines(tx, tenant, input.lines, ['INCOME']);
  const currency = (input.currency ?? customer.currency ?? tenant.baseCurrency).toUpperCase();
  const exchangeRate = currency === tenant.baseCurrency ? '1' : input.exchangeRate;

  let invoiceNumber = input.invoiceNumber?.trim();
  if (invoiceNumber) {
    const duplicate = await tx.invoice.findFirst({ where: { businessId: tenant.businessId, invoiceNumber, status: { not: 'VOID' } } });
    if (duplicate) throw Errors.conflict(`Invoice number ${invoiceNumber} is already used by another invoice`, { code: 'DUPLICATE_NUMBER' });
  } else {
    invoiceNumber = await nextDocumentNumber(tx, tenant.businessId, 'invoice');
  }

  const issueDate = new Date(`${input.issueDate}T00:00:00.000Z`);
  const dueDate = new Date(`${input.dueDate}T00:00:00.000Z`);
  let invoice = await tx.invoice.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      customerId: customer.id,
      invoiceNumber,
      issueDate,
      dueDate,
      currency,
      exchangeRate,
      subtotal: computed.subtotal,
      taxAmount: computed.taxAmount,
      total: computed.total,
      amountPaid: '0',
      status: 'DRAFT',
      notes: input.notes ?? null,
      createdById: tenant.userId ?? tenant.actorId,
      lines: { create: computed.lines.map((l) => ({ ...l })) },
    },
    include: { lines: true, customer: true },
  });

  if (!input.saveAsDraft) {
    invoice = await issueInvoiceInTx(tx, tenant, invoice, computed, input.idempotencyKey ? `invoice:${input.idempotencyKey}` : `invoice:${invoice.id}`);
  }

  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: input.saveAsDraft ? 'invoice.created' : 'invoice.issued',
    entityType: 'Invoice',
    entityId: invoice.id,
    after: { invoiceNumber, customerId: customer.id, total: invoice.total.toString(), currency, status: invoice.status, journalEntryId: invoice.journalEntryId },
  });
  return invoice;
}

async function issueInvoiceInTx(
  tx: Tx,
  tenant: TenantContext,
  invoice: InvoiceWithRelations,
  precomputed: { lines: ComputedDocumentLine[]; subtotal: Prisma.Decimal; taxAmount: Prisma.Decimal; total: Prisma.Decimal } | null,
  idempotencyKey: string,
): Promise<InvoiceWithRelations> {
  if (invoice.status !== 'DRAFT') {
    if (invoice.status === 'VOID') throw Errors.conflict('A voided invoice cannot be issued', { code: 'INVALID_STATE' });
    return invoice;
  }
  const computed =
    precomputed ??
    (await computeDocumentLines(
      tx,
      tenant,
      invoice.lines.map((l) => ({ accountId: l.accountId, description: l.description, quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString(), taxRate: l.taxRate.toString() })),
      ['INCOME'],
    ));

  const ar = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.AR);
  const vatPayable = computed.taxAmount.gt(0) ? await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.VAT_PAYABLE) : null;

  const lines: Array<{ accountId: string; description: string; debit?: string; credit?: string; customerId?: string }> = [
    { accountId: ar.id, description: `Invoice ${invoice.invoiceNumber} - ${invoice.customer.name}`, debit: computed.total.toFixed(4), customerId: invoice.customerId },
  ];
  const revenueByAccount = new Map<string, { amount: Prisma.Decimal; description: string }>();
  for (const line of computed.lines) {
    const existing = revenueByAccount.get(line.accountId);
    if (existing) existing.amount = existing.amount.plus(line.netAmount);
    else revenueByAccount.set(line.accountId, { amount: line.netAmount, description: line.description });
  }
  for (const [accountId, bucket] of revenueByAccount) {
    lines.push({ accountId, description: bucket.description, credit: randomRound(bucket.amount), customerId: invoice.customerId });
  }
  if (vatPayable && computed.taxAmount.gt(0)) {
    lines.push({ accountId: vatPayable.id, description: `Output VAT - Invoice ${invoice.invoiceNumber}`, credit: computed.taxAmount.toFixed(4), customerId: invoice.customerId });
  }

  const journal = await createJournalEntry(tx, {
    tenant,
    date: invoice.issueDate.toISOString().slice(0, 10),
    description: `Invoice ${invoice.invoiceNumber} - ${invoice.customer.name}`.slice(0, 500),
    reference: invoice.invoiceNumber,
    currency: invoice.currency,
    exchangeRate: invoice.exchangeRate.toString(),
    lines,
    source: 'INVOICE',
    sourceType: 'Invoice',
    sourceId: invoice.id,
    posted: true,
    idempotencyKey,
    actorId: tenant.actorId,
  });

  return tx.invoice.update({
    where: { id: invoice.id },
    data: { status: 'ISSUED', journalEntryId: journal.id },
    include: { lines: true, customer: true },
  });
}

function randomRound(value: Prisma.Decimal): string {
  return value.toFixed(4);
}

/** Issue a draft invoice (idempotent for already-issued invoices). */
export async function issueInvoice(tx: Tx, tenant: TenantContext, invoiceId: string): Promise<InvoiceWithRelations> {
  const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, businessId: tenant.businessId }, include: { lines: true, customer: true } });
  if (!invoice) throw Errors.notFound('Invoice');
  if (invoice.status !== 'DRAFT') {
    if (invoice.status === 'VOID') throw Errors.conflict('A voided invoice cannot be issued', { code: 'INVALID_STATE' });
    return invoice;
  }
  const issued = await issueInvoiceInTx(tx, tenant, invoice, null, `invoice:${invoice.id}`);
  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'invoice.issued',
    entityType: 'Invoice',
    entityId: invoice.id,
    before: { status: 'DRAFT' },
    after: { status: issued.status, journalEntryId: issued.journalEntryId },
  });
  return issued;
}

export interface RecordCustomerPaymentInput {
  invoiceId?: string;
  amount: string;
  date: string;
  method: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CARD' | 'CHEQUE' | 'OTHER';
  reference?: string;
  bankAccountId?: string;
  depositAccountId?: string;
  idempotencyKey?: string;
}

export type CustomerPaymentWithInvoice = CustomerPayment & { invoice: Invoice | null };

/** Record a customer receipt against an issued invoice. Debit deposit/bank, credit AR. */
export async function recordCustomerPayment(tx: Tx, tenant: TenantContext, input: RecordCustomerPaymentInput): Promise<CustomerPaymentWithInvoice> {
  if (!input.invoiceId) {
    throw Errors.unprocessable('invoiceId is required: customer payments must be allocated to an issued invoice', 'INVOICE_REQUIRED');
  }
  const idemKey = input.idempotencyKey ? `customer-payment:${input.idempotencyKey}` : null;
  if (idemKey) {
    const existingJournal = await tx.journalEntry.findFirst({ where: { businessId: tenant.businessId, idempotencyKey: idemKey } });
    if (existingJournal) {
      const existingPayment = await tx.customerPayment.findFirst({ where: { journalEntryId: existingJournal.id, businessId: tenant.businessId }, include: { invoice: true } });
      if (existingPayment) return existingPayment;
    }
  }

  const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId, businessId: tenant.businessId }, include: { customer: true } });
  if (!invoice) throw Errors.notFound('Invoice');
  if (invoice.status === 'DRAFT') throw Errors.unprocessable('This invoice is still a draft. Issue it before recording a payment.', 'INVOICE_NOT_ISSUED');
  if (invoice.status === 'VOID') throw Errors.unprocessable('A voided invoice cannot receive payments', 'INVOICE_VOID');
  if (invoice.status === 'PAID') throw Errors.unprocessable(`Invoice ${invoice.invoiceNumber} is already fully paid`, 'INVOICE_ALREADY_PAID');
  if (invoice.status !== 'ISSUED' && invoice.status !== 'PARTIALLY_PAID') {
    throw Errors.unprocessable(`Invoice ${invoice.invoiceNumber} cannot receive payments in status ${invoice.status}`, 'INVALID_STATE');
  }

  const amount = roundLedger(input.amount);
  if (amount.lte(0)) throw Errors.unprocessable('Payment amount must be greater than zero', 'INVALID_AMOUNT');
  const outstanding = roundLedger(dec(invoice.total).minus(dec(invoice.amountPaid)));
  if (amount.gt(outstanding)) {
    throw Errors.unprocessable(
      `Payment of ${amount.toFixed(2)} exceeds the outstanding balance of ${outstanding.toFixed(2)} ${invoice.currency} on invoice ${invoice.invoiceNumber}`,
      'OVERPAYMENT',
      { outstanding: outstanding.toFixed(4), amount: amount.toFixed(4) },
    );
  }

  let depositAccountId: string;
  if (input.bankAccountId) {
    const bankAccount = await tx.bankAccount.findFirst({ where: { id: input.bankAccountId, businessId: tenant.businessId } });
    if (!bankAccount) throw Errors.notFound('Bank account');
    depositAccountId = bankAccount.glAccountId;
  } else if (input.depositAccountId) {
    const account = await tx.account.findFirst({ where: { id: input.depositAccountId, businessId: tenant.businessId } });
    if (!account) throw Errors.unprocessable('Deposit account not found in this business', 'ACCOUNT_NOT_FOUND');
    if (account.type !== 'ASSET' || !account.isActive) throw Errors.unprocessable('Deposit account must be an active asset account', 'INVALID_DEPOSIT_ACCOUNT');
    depositAccountId = account.id;
  } else {
    const account = await findSystemAccount(tx, tenant.businessId, paymentAccountCode(input.method));
    depositAccountId = account.id;
  }
  const ar = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.AR);
  const paymentNumber = await nextDocumentNumber(tx, tenant.businessId, 'customer_payment');

  const payment = await tx.customerPayment.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      customerId: invoice.customerId,
      invoiceId: invoice.id,
      paymentNumber,
      date: new Date(`${input.date}T00:00:00.000Z`),
      amount: amount.toFixed(4),
      currency: invoice.currency,
      exchangeRate: invoice.exchangeRate,
      method: input.method,
      reference: input.reference ?? null,
      bankAccountId: input.bankAccountId ?? null,
      createdById: tenant.userId ?? tenant.actorId,
    },
  });

  const journal = await createJournalEntry(tx, {
    tenant,
    date: input.date,
    description: `Payment ${paymentNumber} - ${invoice.customer.name} (invoice ${invoice.invoiceNumber})`.slice(0, 500),
    reference: input.reference ?? paymentNumber,
    currency: invoice.currency,
    exchangeRate: invoice.exchangeRate.toString(),
    lines: [
      { accountId: depositAccountId, description: `Customer receipt - ${invoice.customer.name}`, debit: amount.toFixed(4), customerId: invoice.customerId },
      { accountId: ar.id, description: `Settlement of invoice ${invoice.invoiceNumber}`, credit: amount.toFixed(4), customerId: invoice.customerId },
    ],
    source: 'PAYMENT',
    sourceType: 'CustomerPayment',
    sourceId: payment.id,
    posted: true,
    idempotencyKey: idemKey ?? `customer-payment:${payment.id}`,
    actorId: tenant.actorId,
  });

  const updatedPayment = await tx.customerPayment.update({ where: { id: payment.id }, data: { journalEntryId: journal.id }, include: { invoice: true } });
  const newPaid = roundLedger(dec(invoice.amountPaid).plus(amount));
  const status = newPaid.gte(dec(invoice.total)) ? 'PAID' : 'PARTIALLY_PAID';
  await tx.invoice.update({ where: { id: invoice.id }, data: { amountPaid: newPaid.toFixed(4), status } });

  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'payment.customer_recorded',
    entityType: 'CustomerPayment',
    entityId: payment.id,
    after: { paymentNumber, invoiceId: invoice.id, amount: amount.toFixed(4), currency: invoice.currency, journalEntryId: journal.id, invoiceStatus: status },
  });
  return updatedPayment;
}
