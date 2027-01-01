import { Decimal, dec, roundLedger } from '@yvonne/shared';
import type {
  AccountType,
  LedgerAccount,
  LedgerLine,
  PostedEntry,
  TaggedLedgerLine,
} from './types';

function lineBaseDebit(line: LedgerLine): Decimal {
  return dec(line.baseDebit !== undefined ? line.baseDebit : line.debit);
}

function lineBaseCredit(line: LedgerLine): Decimal {
  return dec(line.baseCredit !== undefined ? line.baseCredit : line.credit);
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  debit: Decimal;
  credit: Decimal;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totalDebit: Decimal;
  totalCredit: Decimal;
  balanced: boolean;
}

/**
 * Trial balance from posted journal lines (base currency). Each account's net
 * balance is presented on its natural side. The sum of debit balances must
 * equal the sum of credit balances.
 */
export function buildTrialBalance(
  accounts: LedgerAccount[],
  lines: LedgerLine[],
  options: { includeZero?: boolean } = {},
): TrialBalance {
  const totals = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const account of accounts) {
    totals.set(account.id, { debit: new Decimal(0), credit: new Decimal(0) });
  }

  for (const line of lines) {
    const bucket = totals.get(line.accountId);
    if (!bucket) continue;
    bucket.debit = bucket.debit.plus(lineBaseDebit(line));
    bucket.credit = bucket.credit.plus(lineBaseCredit(line));
  }

  const rows: TrialBalanceRow[] = [];
  for (const account of [...accounts].sort((a, b) => a.code.localeCompare(b.code))) {
    const bucket = totals.get(account.id)!;
    const net = bucket.debit.minus(bucket.credit);
    if (net.isZero() && !options.includeZero) continue;
    rows.push({
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      debit: roundLedger(net.gt(0) ? net : new Decimal(0)),
      credit: roundLedger(net.lt(0) ? net.abs() : new Decimal(0)),
    });
  }

  const totalDebit = rows.reduce((acc, r) => acc.plus(r.debit), new Decimal(0));
  const totalCredit = rows.reduce((acc, r) => acc.plus(r.credit), new Decimal(0));

  return { rows, totalDebit, totalCredit, balanced: totalDebit.eq(totalCredit) };
}

export interface StatementSectionLine {
  accountId: string;
  code: string;
  name: string;
  amount: Decimal;
}

export interface StatementSection {
  lines: StatementSectionLine[];
  total: Decimal;
}

export interface IncomeStatement {
  revenue: StatementSection;
  costOfSales: StatementSection;
  grossProfit: Decimal;
  operatingExpenses: StatementSection;
  operatingProfit: Decimal;
  otherIncome: StatementSection;
  netProfit: Decimal;
}

function netCredit(accountId: string, map: Map<string, { debit: Decimal; credit: Decimal }>): Decimal {
  const b = map.get(accountId) ?? { debit: new Decimal(0), credit: new Decimal(0) };
  return b.credit.minus(b.debit);
}

/**
 * Income statement for a set of posted lines (already filtered to the period).
 *  • INCOME accounts with subtype OTHER_INCOME → other income.
 *  • EXPENSE accounts with subtype COST_OF_SALES → cost of sales.
 *  • Remaining expenses → operating expenses.
 */
export function buildIncomeStatement(accounts: LedgerAccount[], lines: LedgerLine[]): IncomeStatement {
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const line of lines) {
    const b = map.get(line.accountId) ?? { debit: new Decimal(0), credit: new Decimal(0) };
    b.debit = b.debit.plus(lineBaseDebit(line));
    b.credit = b.credit.plus(lineBaseCredit(line));
    map.set(line.accountId, b);
  }

  const sorted = [...accounts].sort((a, b) => a.code.localeCompare(b.code));
  const revenue: StatementSectionLine[] = [];
  const costOfSales: StatementSectionLine[] = [];
  const operatingExpenses: StatementSectionLine[] = [];
  const otherIncome: StatementSectionLine[] = [];

  for (const account of sorted) {
    if (account.type === 'INCOME') {
      const amount = roundLedger(netCredit(account.id, map));
      if (amount.isZero()) continue;
      const row = { accountId: account.id, code: account.code, name: account.name, amount };
      if (account.subtype === 'OTHER_INCOME') otherIncome.push(row);
      else revenue.push(row);
    } else if (account.type === 'EXPENSE') {
      const amount = roundLedger(netCredit(account.id, map).negated());
      if (amount.isZero()) continue;
      const row = { accountId: account.id, code: account.code, name: account.name, amount };
      if (account.subtype === 'COST_OF_SALES') costOfSales.push(row);
      else operatingExpenses.push(row);
    }
  }

  const section = (rows: StatementSectionLine[]): StatementSection => ({
    lines: rows,
    total: rows.reduce((acc, r) => acc.plus(r.amount), new Decimal(0)),
  });

  const rev = section(revenue);
  const cogs = section(costOfSales);
  const opex = section(operatingExpenses);
  const other = section(otherIncome);

  const grossProfit = roundLedger(rev.total.minus(cogs.total));
  const operatingProfit = roundLedger(grossProfit.minus(opex.total));
  const netProfit = roundLedger(operatingProfit.plus(other.total));

  return {
    revenue: rev,
    costOfSales: cogs,
    grossProfit,
    operatingExpenses: opex,
    operatingProfit,
    otherIncome: other,
    netProfit,
  };
}

export interface BalanceSheetLine {
  accountId: string;
  code: string;
  name: string;
  subtype?: string | null;
  balance: Decimal;
}

export interface BalanceSheet {
  assets: { lines: BalanceSheetLine[]; total: Decimal };
  liabilities: { lines: BalanceSheetLine[]; total: Decimal };
  equity: { lines: BalanceSheetLine[]; total: Decimal };
  currentEarnings: Decimal;
  totalLiabilitiesAndEquity: Decimal;
  balanced: boolean;
}

/** Balance sheet as of a date, including current-period earnings in equity. */
export function buildBalanceSheet(accounts: LedgerAccount[], lines: LedgerLine[]): BalanceSheet {
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const line of lines) {
    const b = map.get(line.accountId) ?? { debit: new Decimal(0), credit: new Decimal(0) };
    b.debit = b.debit.plus(lineBaseDebit(line));
    b.credit = b.credit.plus(lineBaseCredit(line));
    map.set(line.accountId, b);
  }

  const assets: BalanceSheetLine[] = [];
  const liabilities: BalanceSheetLine[] = [];
  const equity: BalanceSheetLine[] = [];
  let earnings = new Decimal(0);

  for (const account of [...accounts].sort((a, b) => a.code.localeCompare(b.code))) {
    const b = map.get(account.id);
    if (!b) continue;
    if (account.type === 'ASSET') {
      const balance = roundLedger(b.debit.minus(b.credit));
      if (!balance.isZero()) {
        assets.push({ accountId: account.id, code: account.code, name: account.name, subtype: account.subtype, balance });
      }
    } else if (account.type === 'LIABILITY') {
      const balance = roundLedger(b.credit.minus(b.debit));
      if (!balance.isZero()) {
        liabilities.push({ accountId: account.id, code: account.code, name: account.name, subtype: account.subtype, balance });
      }
    } else if (account.type === 'EQUITY') {
      const balance = roundLedger(b.credit.minus(b.debit));
      if (!balance.isZero()) {
        equity.push({ accountId: account.id, code: account.code, name: account.name, subtype: account.subtype, balance });
      }
    } else if (account.type === 'INCOME') {
      earnings = earnings.plus(b.credit).minus(b.debit);
    } else if (account.type === 'EXPENSE') {
      earnings = earnings.minus(b.debit).plus(b.credit);
    }
  }

  const assetTotal = roundLedger(assets.reduce((acc, l) => acc.plus(l.balance), new Decimal(0)));
  const liabilityTotal = roundLedger(liabilities.reduce((acc, l) => acc.plus(l.balance), new Decimal(0)));
  const equityTotal = roundLedger(equity.reduce((acc, l) => acc.plus(l.balance), new Decimal(0)));
  const currentEarnings = roundLedger(earnings);
  const totalLiabilitiesAndEquity = roundLedger(liabilityTotal.plus(equityTotal).plus(currentEarnings));

  return {
    assets: { lines: assets, total: assetTotal },
    liabilities: { lines: liabilities, total: liabilityTotal },
    equity: { lines: equity, total: equityTotal },
    currentEarnings,
    totalLiabilitiesAndEquity,
    balanced: assetTotal.eq(totalLiabilitiesAndEquity),
  };
}

export type CashFlowCategory = 'OPERATING' | 'INVESTING' | 'FINANCING';

export interface CashFlowDetail {
  entryId: string;
  date: Date;
  description: string;
  amount: Decimal;
  category: CashFlowCategory;
}

export interface CashFlowStatement {
  openingCash: Decimal;
  operating: Decimal;
  investing: Decimal;
  financing: Decimal;
  netCashFlow: Decimal;
  closingCash: Decimal;
  closingCashFromLedger: Decimal;
  balanced: boolean;
  details: CashFlowDetail[];
}

export function isCashAccount(account: LedgerAccount): boolean {
  return account.subtype === 'CASH' || account.subtype === 'BANK';
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function classifyEntry(
  entry: PostedEntry,
  nonCashAccounts: LedgerAccount[],
): CashFlowCategory {
  const subtypes = nonCashAccounts.map((a) => a.subtype ?? '');
  const types = nonCashAccounts.map((a) => a.type);
  if (types.includes('EQUITY') || subtypes.some((s) => s === 'LOAN' || s === 'BORROWING' || s === 'FINANCING')) {
    return 'FINANCING';
  }
  if (subtypes.some((s) => s === 'FIXED_ASSET' || s === 'INVESTMENT' || s === 'INTANGIBLE')) {
    return 'INVESTING';
  }
  return 'OPERATING';
}

/**
 * Direct-method cash flow statement built from posted journals. Cash accounts
 * are accounts with subtype CASH or BANK. Each cash-moving entry is classified
 * by its counterpart accounts (financing / investing / operating).
 */
export function buildCashFlowStatement(
  accounts: LedgerAccount[],
  entries: PostedEntry[],
  options: { from?: Date | string; to?: Date | string } = {},
): CashFlowStatement {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const cashAccountIds = new Set(accounts.filter(isCashAccount).map((a) => a.id));
  const fromDate = options.from ? toDate(options.from) : undefined;
  const toDateValue = options.to ? toDate(options.to) : undefined;

  let openingCash = new Decimal(0);
  let closingCashFromLedger = new Decimal(0);
  let operating = new Decimal(0);
  let investing = new Decimal(0);
  let financing = new Decimal(0);
  const details: CashFlowDetail[] = [];

  const sorted = [...entries].sort((a, b) => toDate(a.date).getTime() - toDate(b.date).getTime());

  for (const entry of sorted) {
    const date = toDate(entry.date);
    let cashDelta = new Decimal(0);
    const counterparts: LedgerAccount[] = [];

    for (const line of entry.lines) {
      const baseSigned = lineBaseDebit(line).minus(lineBaseCredit(line));
      if (cashAccountIds.has(line.accountId)) {
        cashDelta = cashDelta.plus(baseSigned);
      } else {
        const account = accountMap.get(line.accountId);
        if (account) counterparts.push(account);
      }
    }

    if (cashDelta.isZero()) continue;

    if (fromDate && date.getTime() < fromDate.getTime()) {
      openingCash = openingCash.plus(cashDelta);
      closingCashFromLedger = closingCashFromLedger.plus(cashDelta);
      continue;
    }
    if (toDateValue && date.getTime() > toDateValue.getTime()) continue;

    closingCashFromLedger = closingCashFromLedger.plus(cashDelta);
    const category = classifyEntry(entry, counterparts);
    if (category === 'OPERATING') operating = operating.plus(cashDelta);
    else if (category === 'INVESTING') investing = investing.plus(cashDelta);
    else financing = financing.plus(cashDelta);

    details.push({
      entryId: entry.id,
      date,
      description: entry.description ?? '',
      amount: roundLedger(cashDelta),
      category,
    });
  }

  const netCashFlow = roundLedger(operating.plus(investing).plus(financing));
  const closingCash = roundLedger(openingCash.plus(netCashFlow));

  return {
    openingCash: roundLedger(openingCash),
    operating: roundLedger(operating),
    investing: roundLedger(investing),
    financing: roundLedger(financing),
    netCashFlow,
    closingCash,
    closingCashFromLedger: roundLedger(closingCashFromLedger),
    balanced: closingCash.eq(roundLedger(closingCashFromLedger)),
    details,
  };
}

export interface AccountBalance {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  debit: Decimal;
  credit: Decimal;
  /** Signed balance in base currency: debit positive, credit negative. */
  signedBalance: Decimal;
  /** Balance on the account's normal side. */
  normalBalanceAmount: Decimal;
}

/** Net base-currency balances for every account. */
export function computeAccountBalances(accounts: LedgerAccount[], lines: LedgerLine[]): AccountBalance[] {
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const line of lines) {
    const b = map.get(line.accountId) ?? { debit: new Decimal(0), credit: new Decimal(0) };
    b.debit = b.debit.plus(lineBaseDebit(line));
    b.credit = b.credit.plus(lineBaseCredit(line));
    map.set(line.accountId, b);
  }

  return [...accounts]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((account) => {
      const b = map.get(account.id) ?? { debit: new Decimal(0), credit: new Decimal(0) };
      const signed = roundLedger(b.debit.minus(b.credit));
      const normalAmount =
        account.normalBalance === 'DEBIT' ? signed : signed.negated();
      return {
        accountId: account.id,
        code: account.code,
        name: account.name,
        type: account.type,
        debit: roundLedger(b.debit),
        credit: roundLedger(b.credit),
        signedBalance: signed,
        normalBalanceAmount: roundLedger(normalAmount),
      };
    });
}

export interface GeneralLedgerRow {
  entryId: string;
  date: Date;
  description: string;
  reference: string | null;
  debit: Decimal;
  credit: Decimal;
  runningBalance: Decimal;
}

/** General ledger for one account with a running debit-positive balance. */
export function buildGeneralLedger(params: {
  openingBalance: Decimal;
  lines: Array<{
    entryId: string;
    date: Date | string;
    description?: string | null;
    reference?: string | null;
    debit: Decimal;
    credit: Decimal;
  }>;
}): { rows: GeneralLedgerRow[]; closingBalance: Decimal } {
  let running = dec(params.openingBalance);
  const sorted = [...params.lines].sort((a, b) => toDate(a.date).getTime() - toDate(b.date).getTime());
  const rows: GeneralLedgerRow[] = sorted.map((line) => {
    running = roundLedger(running.plus(line.debit).minus(line.credit));
    return {
      entryId: line.entryId,
      date: toDate(line.date),
      description: line.description ?? '',
      reference: line.reference ?? null,
      debit: roundLedger(line.debit),
      credit: roundLedger(line.credit),
      runningBalance: running,
    };
  });
  return { rows, closingBalance: roundLedger(running) };
}

/** Extract lines from posted entries, optionally filtered by date range. */
export function collectLines(
  entries: PostedEntry[],
  options: { from?: Date | string; to?: Date | string } = {},
): TaggedLedgerLine[] {
  const fromDate = options.from ? toDate(options.from) : undefined;
  const toDateValue = options.to ? toDate(options.to) : undefined;
  const out: TaggedLedgerLine[] = [];
  for (const entry of entries) {
    const date = toDate(entry.date);
    if (fromDate && date.getTime() < fromDate.getTime()) continue;
    if (toDateValue && date.getTime() > toDateValue.getTime()) continue;
    for (const line of entry.lines) {
      out.push({ ...line, journalEntryId: entry.id, date, description: entry.description });
    }
  }
  return out;
}

/** For a filtered period, compute each account's net activity in base currency. */
export function periodAccountActivity(
  accounts: LedgerAccount[],
  lines: LedgerLine[],
): Array<{ accountId: string; code: string; name: string; type: AccountType; debit: Decimal; credit: Decimal }> {
  return computeAccountBalances(accounts, lines).map((b) => ({
    accountId: b.accountId,
    code: b.code,
    name: b.name,
    type: b.type,
    debit: b.debit,
    credit: b.credit,
  }));
}
