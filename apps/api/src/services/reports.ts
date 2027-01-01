import type { Account, Prisma, PrismaClient } from '@yvonne/database';
import {
  buildBalanceSheet,
  buildCashFlowStatement,
  buildGeneralLedger,
  buildIncomeStatement,
  buildTrialBalance,
  collectLines,
  computeAccountBalances,
  computeAging,
  isCashAccount,
  type AgingItem,
  type LedgerAccount,
  type PostedEntry,
} from '@yvonne/accounting-engine';
import { Decimal, dec, roundLedger, parseDateOnly } from '@yvonne/shared';
import { deriveFinancialSignals, type FinancialSignal } from '@yvonne/finance';
import type { TenantContext } from '../types';
import { loadPostedEntries, toLedgerAccount, toPostedEntries, type JournalWithLines } from './accounting';

type Db = PrismaClient | Prisma.TransactionClient;

export function toDateOnlyUtc(value: string): Date {
  return parseDateOnly(value);
}

export function monthToDateRange(today: string): { from: string; to: string } {
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export function resolveReportRange(tenant: TenantContext, query: { from?: string; to?: string }): { from: string; to: string } {
  const defaults = monthToDateRange(tenant.today);
  const from = query.from ?? defaults.from;
  const to = query.to ?? (query.from ? tenant.today : defaults.to);
  return { from, to };
}

export async function loadLedgerAccounts(db: Pick<Db, 'account'>, businessId: string): Promise<{ accounts: Account[]; ledgerAccounts: LedgerAccount[] }> {
  const accounts = await db.account.findMany({ where: { businessId }, orderBy: { code: 'asc' } });
  return { accounts, ledgerAccounts: accounts.map(toLedgerAccount) };
}

export async function trialBalanceReport(db: Db, tenant: TenantContext, range: { from?: string; to?: string }) {
  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const to = range.to ? toDateOnlyUtc(range.to) : undefined;
  const from = range.from ? toDateOnlyUtc(range.from) : undefined;
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  const lines = collectLines(toPostedEntries(entries), { from, to });
  return buildTrialBalance(ledgerAccounts, lines);
}

export async function profitAndLossReport(db: Db, tenant: TenantContext, range: { from: string; to: string }) {
  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const from = toDateOnlyUtc(range.from);
  const to = toDateOnlyUtc(range.to);
  const entries = await loadPostedEntries(db, tenant.businessId, { from, to });
  const lines = collectLines(toPostedEntries(entries), { from, to });
  return { from: range.from, to: range.to, ...buildIncomeStatement(ledgerAccounts, lines) };
}

export async function balanceSheetReport(db: Db, tenant: TenantContext, asOf: string) {
  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const to = toDateOnlyUtc(asOf);
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  const lines = collectLines(toPostedEntries(entries));
  return { asOf, ...buildBalanceSheet(ledgerAccounts, lines) };
}

export async function cashFlowReport(db: Db, tenant: TenantContext, range: { from: string; to: string }) {
  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const from = toDateOnlyUtc(range.from);
  const to = toDateOnlyUtc(range.to);
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  return { from: range.from, to: range.to, ...buildCashFlowStatement(ledgerAccounts, toPostedEntries(entries), { from, to }) };
}

export async function cashPositionReport(db: Db, tenant: TenantContext, asOf?: string) {
  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const to = asOf ? toDateOnlyUtc(asOf) : toDateOnlyUtc(tenant.today);
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  const lines = collectLines(toPostedEntries(entries));
  const balances = computeAccountBalances(ledgerAccounts, lines).filter((b) => {
    const account = ledgerAccounts.find((a) => a.id === b.accountId);
    return account ? isCashAccount(account) : false;
  });
  const total = roundLedger(balances.reduce((acc, b) => acc.plus(b.normalBalanceAmount), new Decimal(0)));
  return {
    asOf: asOf ?? tenant.today,
    currency: tenant.baseCurrency,
    total,
    accounts: balances.map((b) => ({ accountId: b.accountId, code: b.code, name: b.name, balance: b.normalBalanceAmount })),
  };
}

export async function generalLedgerReport(db: Db, tenant: TenantContext, query: { accountId?: string; from?: string; to?: string }) {
  const { accounts, ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const to = query.to ? toDateOnlyUtc(query.to) : undefined;
  const from = query.from ? toDateOnlyUtc(query.from) : undefined;
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  const posted = toPostedEntries(entries);
  const tagged = collectLines(posted, { to });
  const targetAccounts = query.accountId ? accounts.filter((a) => a.id === query.accountId) : accounts;
  if (query.accountId && targetAccounts.length === 0) {
    return { accounts: [], from: query.from ?? null, to: query.to ?? null };
  }
  const sections = targetAccounts.map((account) => {
    const accountLines = tagged.filter((l) => l.accountId === account.id);
    const opening = roundLedger(
      accountLines
        .filter((l) => from && l.date && new Date(l.date).getTime() < from.getTime())
        .reduce((acc, l) => acc.plus(dec(l.baseDebit ?? l.debit)).minus(dec(l.baseCredit ?? l.credit)), new Decimal(0)),
    );
    const inRange = accountLines.filter((l) => {
      if (!l.date) return false;
      const t = new Date(l.date).getTime();
      if (from && t < from.getTime()) return false;
      if (to && t > to.getTime()) return false;
      return true;
    });
    const gl = buildGeneralLedger({
      openingBalance: opening,
      lines: inRange.map((l) => ({
        entryId: l.journalEntryId ?? '',
        date: new Date(l.date as Date | string),
        description: l.description ?? '',
        reference: null,
        debit: dec(l.baseDebit ?? l.debit),
        credit: dec(l.baseCredit ?? l.credit),
      })),
    });
    return {
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      normalBalance: account.normalBalance,
      openingBalance: opening,
      closingBalance: gl.closingBalance,
      rows: gl.rows,
    };
  });
  return { from: query.from ?? null, to: query.to ?? null, accounts: sections };
}

function invoiceOutstandingBase(invoice: { total: Prisma.Decimal; amountPaid: Prisma.Decimal; exchangeRate: Prisma.Decimal }): Decimal {
  return dec(invoice.total).minus(dec(invoice.amountPaid)).times(dec(invoice.exchangeRate));
}
function billOutstandingBase(bill: { total: Prisma.Decimal; amountPaid: Prisma.Decimal; exchangeRate: Prisma.Decimal }): Decimal {
  return dec(bill.total).minus(dec(bill.amountPaid)).times(dec(bill.exchangeRate));
}

export async function receivablesAging(db: Db, tenant: TenantContext, asOf?: string) {
  const asOfDate = asOf ?? tenant.today;
  const invoices = await db.invoice.findMany({
    where: { businessId: tenant.businessId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
    include: { customer: { select: { name: true } } },
    orderBy: { dueDate: 'asc' },
  });
  const items: AgingItem[] = invoices
    .filter((inv) => dec(inv.total).gt(dec(inv.amountPaid)))
    .map((inv) => ({
      id: inv.id,
      reference: inv.invoiceNumber,
      partyId: inv.customerId,
      partyName: inv.customer.name,
      dueDate: inv.dueDate,
      total: dec(inv.total).times(dec(inv.exchangeRate)),
      paid: dec(inv.amountPaid).times(dec(inv.exchangeRate)),
    }));
  return computeAging(items, asOfDate);
}

export async function payablesAging(db: Db, tenant: TenantContext, asOf?: string) {
  const asOfDate = asOf ?? tenant.today;
  const bills = await db.bill.findMany({
    where: { businessId: tenant.businessId, status: { in: ['ENTERED', 'PARTIALLY_PAID'] } },
    include: { supplier: { select: { name: true } } },
    orderBy: { dueDate: 'asc' },
  });
  const items: AgingItem[] = bills
    .filter((bill) => dec(bill.total).gt(dec(bill.amountPaid)))
    .map((bill) => ({
      id: bill.id,
      reference: bill.billNumber,
      partyId: bill.supplierId,
      partyName: bill.supplier.name,
      dueDate: bill.dueDate,
      total: dec(bill.total).times(dec(bill.exchangeRate)),
      paid: dec(bill.amountPaid).times(dec(bill.exchangeRate)),
    }));
  return computeAging(items, asOfDate);
}

export interface DashboardSummary {
  business: { id: string; name: string; baseCurrency: string; countryCode: string; today: string };
  period: { from: string; to: string };
  cash: { total: Decimal; accounts: Array<{ code: string; name: string; balance: Decimal }> };
  receivables: { outstanding: Decimal; overdueAmount: Decimal; overdueCount: number; count: number };
  payables: { outstanding: Decimal; overdueAmount: Decimal; overdueCount: number; count: number };
  monthToDate: { revenue: Decimal; expenses: Decimal; netProfit: Decimal };
  counts: {
    pendingApprovals: number;
    draftJournals: number;
    unreconciledBankTransactions: number;
    issuedInvoices: number;
    openBills: number;
    customers: number;
    suppliers: number;
    documents: number;
  };
  signals: FinancialSignal[];
}

export async function dashboardSummary(db: Db, tenant: TenantContext): Promise<DashboardSummary> {
  const range = monthToDateRange(tenant.today);
  const from = toDateOnlyUtc(range.from);
  const to = toDateOnlyUtc(range.to);
  const today = toDateOnlyUtc(tenant.today);

  const { ledgerAccounts } = await loadLedgerAccounts(db, tenant.businessId);
  const entries = await loadPostedEntries(db, tenant.businessId, { to });
  const posted = toPostedEntries(entries);
  const allLines = collectLines(posted);
  const balances = computeAccountBalances(ledgerAccounts, allLines);
  const cashAccounts = ledgerAccounts.filter(isCashAccount);
  const cashRows = balances
    .filter((b) => cashAccounts.some((a) => a.id === b.accountId))
    .map((b) => ({ code: b.code, name: b.name, balance: b.normalBalanceAmount }));
  const cashTotal = roundLedger(cashRows.reduce((acc, r) => acc.plus(r.balance), new Decimal(0)));

  const mtdLines = collectLines(posted, { from, to });
  const pnl = buildIncomeStatement(ledgerAccounts, mtdLines);
  const expenses = roundLedger(pnl.costOfSales.total.plus(pnl.operatingExpenses.total));

  const [invoices, bills, pendingApprovals, draftJournals, unreconciledBankTransactions, customers, suppliers, documents] = await Promise.all([
    db.invoice.findMany({ where: { businessId: tenant.businessId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } } }),
    db.bill.findMany({ where: { businessId: tenant.businessId, status: { in: ['ENTERED', 'PARTIALLY_PAID'] } } }),
    db.approvalRequest.count({ where: { businessId: tenant.businessId, status: 'PENDING' } }),
    db.journalEntry.count({ where: { businessId: tenant.businessId, status: 'DRAFT' } }),
    db.bankTransaction.count({ where: { businessId: tenant.businessId, status: 'UNMATCHED' } }),
    db.customer.count({ where: { businessId: tenant.businessId, isActive: true } }),
    db.supplier.count({ where: { businessId: tenant.businessId, isActive: true } }),
    db.document.count({ where: { businessId: tenant.businessId } }),
  ]);

  let receivablesOutstanding = new Decimal(0);
  let overdueReceivablesAmount = new Decimal(0);
  let overdueReceivablesCount = 0;
  for (const inv of invoices) {
    const outstanding = invoiceOutstandingBase(inv);
    if (outstanding.lte(0)) continue;
    receivablesOutstanding = receivablesOutstanding.plus(outstanding);
    if (inv.dueDate.getTime() < today.getTime()) {
      overdueReceivablesAmount = overdueReceivablesAmount.plus(outstanding);
      overdueReceivablesCount += 1;
    }
  }
  let payablesOutstanding = new Decimal(0);
  let overduePayablesAmount = new Decimal(0);
  let overduePayablesCount = 0;
  for (const bill of bills) {
    const outstanding = billOutstandingBase(bill);
    if (outstanding.lte(0)) continue;
    payablesOutstanding = payablesOutstanding.plus(outstanding);
    if (bill.dueDate.getTime() < today.getTime()) {
      overduePayablesAmount = overduePayablesAmount.plus(outstanding);
      overduePayablesCount += 1;
    }
  }

  const billsWithoutDoc = await db.bill.count({ where: { businessId: tenant.businessId, status: { in: ['DRAFT', 'ENTERED', 'PARTIALLY_PAID'] }, documentId: null } });
  const signals = deriveFinancialSignals({
    baseCurrency: tenant.baseCurrency,
    overdueReceivablesCount,
    overdueReceivablesAmount: roundLedger(overdueReceivablesAmount),
    overduePayablesCount,
    overduePayablesAmount: roundLedger(overduePayablesAmount),
    cashPosition: cashTotal,
    netProfitPeriod: pnl.netProfit,
    pendingApprovalsCount: pendingApprovals,
    unreconciledBankTransactions,
    missingDocumentInvoices: billsWithoutDoc,
  });

  return {
    business: { id: tenant.businessId, name: tenant.businessName, baseCurrency: tenant.baseCurrency, countryCode: tenant.countryCode, today: tenant.today },
    period: range,
    cash: { total: cashTotal, accounts: cashRows },
    receivables: {
      outstanding: roundLedger(receivablesOutstanding),
      overdueAmount: roundLedger(overdueReceivablesAmount),
      overdueCount: overdueReceivablesCount,
      count: invoices.filter((i) => dec(i.total).gt(dec(i.amountPaid))).length,
    },
    payables: {
      outstanding: roundLedger(payablesOutstanding),
      overdueAmount: roundLedger(overduePayablesAmount),
      overdueCount: overduePayablesCount,
      count: bills.filter((b) => dec(b.total).gt(dec(b.amountPaid))).length,
    },
    monthToDate: { revenue: pnl.revenue.total, expenses, netProfit: pnl.netProfit },
    counts: {
      pendingApprovals,
      draftJournals,
      unreconciledBankTransactions,
      issuedInvoices: invoices.length,
      openBills: bills.length,
      customers,
      suppliers,
      documents,
    },
    signals,
  };
}

export type { JournalWithLines };
