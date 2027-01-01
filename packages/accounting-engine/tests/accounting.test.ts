import { describe, expect, it } from 'vitest';
import { Decimal } from '@yvonne/shared';
import {
  buildBalanceSheet,
  buildCashFlowStatement,
  buildGeneralLedger,
  buildIncomeStatement,
  buildReversalLines,
  buildTrialBalance,
  calculateDocumentTotals,
  calculateFxGainLoss,
  collectLines,
  computeAccountBalances,
  computeAging,
  convertLinesToBase,
  fxGainLossOnSettlement,
  validateJournal,
  type LedgerAccount,
  type PostedEntry,
} from '../src/index';

const A = (id: string, code: string, name: string, type: LedgerAccount['type'], normalBalance: LedgerAccount['normalBalance'], subtype?: string): LedgerAccount => ({
  id,
  code,
  name,
  type,
  normalBalance,
  subtype,
});

const accounts: LedgerAccount[] = [
  A('cash', '1000', 'Cash on Hand', 'ASSET', 'DEBIT', 'CASH'),
  A('bank', '1010', 'Bank', 'ASSET', 'DEBIT', 'BANK'),
  A('ar', '1100', 'Accounts Receivable', 'ASSET', 'DEBIT', 'AR'),
  A('inventory', '1400', 'Inventory', 'ASSET', 'DEBIT', 'INVENTORY'),
  A('equipment', '1500', 'Equipment', 'ASSET', 'DEBIT', 'FIXED_ASSET'),
  A('ap', '2000', 'Accounts Payable', 'LIABILITY', 'CREDIT', 'AP'),
  A('vat', '2100', 'VAT Payable', 'LIABILITY', 'CREDIT', 'TAX_PAYABLE'),
  A('loan', '2400', 'Loan', 'LIABILITY', 'CREDIT', 'LOAN'),
  A('equity', '3000', 'Share Capital', 'EQUITY', 'CREDIT', 'EQUITY'),
  A('sales', '4000', 'Sales Revenue', 'INCOME', 'CREDIT', 'REVENUE'),
  A('other', '4200', 'Other Income', 'INCOME', 'CREDIT', 'OTHER_INCOME'),
  A('cogs', '5000', 'Cost of Goods Sold', 'EXPENSE', 'DEBIT', 'COST_OF_SALES'),
  A('rent', '6000', 'Rent Expense', 'EXPENSE', 'DEBIT', 'OPERATING_EXPENSE'),
  A('utilities', '6010', 'Utilities Expense', 'EXPENSE', 'DEBIT', 'OPERATING_EXPENSE'),
];

const d = (date: string) => new Date(`${date}T00:00:00.000Z`);
const entry = (id: string, date: string, description: string, lines: Array<[string, string, string]>): PostedEntry => ({
  id,
  date: d(date),
  description,
  lines: lines.map(([accountId, debit, credit]) => ({ accountId, debit, credit })),
});

const entries: PostedEntry[] = [
  entry('e1', '2026-01-05', 'Owner investment', [['bank', '100000', '0'], ['equity', '0', '100000']]),
  entry('e2', '2026-01-06', 'Buy inventory on credit', [['inventory', '20000', '0'], ['ap', '0', '20000']]),
  entry('e3', '2026-01-10', 'Credit sale with VAT', [['ar', '58000', '0'], ['sales', '0', '50000'], ['vat', '0', '8000']]),
  entry('e4', '2026-01-12', 'Cost of sales', [['cogs', '20000', '0'], ['inventory', '0', '20000']]),
  entry('e5', '2026-01-15', 'Pay rent and utilities', [['rent', '10000', '0'], ['utilities', '2000', '0'], ['bank', '0', '12000']]),
  entry('e6', '2026-01-20', 'Collect receivable', [['bank', '30000', '0'], ['ar', '0', '30000']]),
  entry('e7', '2026-01-22', 'Receive loan', [['bank', '40000', '0'], ['loan', '0', '40000']]),
  entry('e8', '2026-01-25', 'Buy equipment', [['equipment', '25000', '0'], ['bank', '0', '25000']]),
  entry('e9', '2026-01-28', 'Other income received', [['cash', '1000', '0'], ['other', '0', '1000']]),
];

const allLines = collectLines(entries);

describe('journal validation', () => {
  it('accepts a balanced journal and normalizes decimal lines', () => {
    const result = validateJournal({
      accounts,
      lines: [
        { accountId: 'bank', debit: '100.50', credit: '0' },
        { accountId: 'sales', debit: '0', credit: '100.50' },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.totalDebit.toFixed(2)).toBe('100.50');
      expect(result.totalCredit.toFixed(2)).toBe('100.50');
      expect(result.baseTotalDebit.eq(result.baseTotalCredit)).toBe(true);
      expect(result.lines).toHaveLength(2);
    }
  });

  it('rejects unbalanced journals', () => {
    const result = validateJournal({
      accounts,
      lines: [
        { accountId: 'bank', debit: '100', credit: '0' },
        { accountId: 'sales', debit: '0', credit: '99.99' },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]?.code).toBe('UNBALANCED_JOURNAL');
  });

  it('rejects journals with fewer than two lines or zero totals', () => {
    const single = validateJournal({ accounts, lines: [{ accountId: 'bank', debit: '10', credit: '0' }] });
    expect(single.ok).toBe(false);
    if (!single.ok) expect(single.errors[0]?.code).toBe('EMPTY_JOURNAL');
  });

  it('rejects negative amounts, both-sided lines and zero lines', () => {
    const negative = validateJournal({
      accounts,
      lines: [
        { accountId: 'bank', debit: '-5', credit: '0' },
        { accountId: 'sales', debit: '0', credit: '-5' },
      ],
    });
    expect(negative.ok).toBe(false);
    if (!negative.ok) expect(negative.errors[0]?.code).toBe('INVALID_LINE_AMOUNT');

    const both = validateJournal({
      accounts,
      lines: [
        { accountId: 'bank', debit: '5', credit: '5' },
        { accountId: 'sales', debit: '0', credit: '0' },
      ],
    });
    expect(both.ok).toBe(false);
    if (!both.ok) {
      expect(both.errors.map((e) => e.code)).toEqual(expect.arrayContaining(['BOTH_DEBIT_AND_CREDIT', 'ZERO_AMOUNT_LINE']));
    }
  });

  it('rejects unknown accounts', () => {
    const result = validateJournal({
      accounts,
      lines: [
        { accountId: 'missing', debit: '10', credit: '0' },
        { accountId: 'sales', debit: '0', credit: '10' },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]?.code).toBe('ACCOUNT_NOT_FOUND');
  });

  it('allocates FX rounding differences deterministically so base debits equal credits', () => {
    // 100.01 cents * 1.3333 rounds to 1.3334 while the credit legs round to 1.3335;
    // the converter must adjust a leg so base debits and credits remain equal.
    const result = validateJournal({
      accounts,
      exchangeRate: '1.3333',
      lines: [
        { accountId: 'bank', debit: '1.0001', credit: '0' },
        { accountId: 'sales', debit: '0', credit: '0.3333' },
        { accountId: 'sales', debit: '0', credit: '0.3333' },
        { accountId: 'other', debit: '0', credit: '0.3335' },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.baseTotalDebit.toFixed(4)).toBe('1.3335');
      expect(result.baseTotalCredit.toFixed(4)).toBe('1.3335');
      expect(result.baseTotalDebit.eq(result.baseTotalCredit)).toBe(true);
    }
  });

  it('converts base amounts with convertLinesToBase and rejects non-positive rates', () => {
    const converted = convertLinesToBase(
      [
        { debit: new Decimal('100'), credit: new Decimal('0') },
        { debit: new Decimal('0'), credit: new Decimal('100') },
      ],
      '1.5',
    );
    expect(converted[0]?.baseDebit.toFixed(4)).toBe('150.0000');
    expect(converted[1]?.baseCredit.toFixed(4)).toBe('150.0000');
    expect(() => convertLinesToBase([], '0')).toThrow();
  });

  it('builds balanced reversal lines by swapping debit and credit', () => {
    const reversed = buildReversalLines([
      { accountId: 'bank', debit: '100', credit: '0' },
      { accountId: 'sales', debit: '0', credit: '100', description: 'Sale' },
    ]);
    expect(reversed[0]).toEqual({ accountId: 'bank', description: 'Reversal', debit: '0.0000', credit: '100.0000' });
    expect(reversed[1]?.description).toBe('Reversal: Sale');
    expect(Number(reversed[0]!.credit)).toBe(Number(reversed[1]!.debit));
  });
});

describe('reports', () => {
  it('builds a balanced trial balance', () => {
    const tb = buildTrialBalance(accounts, allLines);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit.eq(tb.totalCredit)).toBe(true);
    expect(tb.totalDebit.toFixed(2)).toBe('219000.00');
    const bank = tb.rows.find((r) => r.accountId === 'bank');
    expect(bank?.debit.toFixed(2)).toBe('133000.00');
    const vat = tb.rows.find((r) => r.accountId === 'vat');
    expect(vat?.credit.toFixed(2)).toBe('8000.00');
    expect(tb.rows.find((r) => r.accountId === 'inventory')).toBeUndefined(); // net zero
  });

  it('builds an income statement with COGS, operating expenses and other income', () => {
    const pl = buildIncomeStatement(accounts, allLines);
    expect(pl.revenue.total.toFixed(2)).toBe('50000.00');
    expect(pl.costOfSales.total.toFixed(2)).toBe('20000.00');
    expect(pl.grossProfit.toFixed(2)).toBe('30000.00');
    expect(pl.operatingExpenses.total.toFixed(2)).toBe('12000.00');
    expect(pl.operatingProfit.toFixed(2)).toBe('18000.00');
    expect(pl.otherIncome.total.toFixed(2)).toBe('1000.00');
    expect(pl.netProfit.toFixed(2)).toBe('19000.00');
  });

  it('filters P&L lines by period', () => {
    const janOnly = collectLines(entries, { from: d('2026-01-01'), to: d('2026-01-10') });
    const pl = buildIncomeStatement(accounts, janOnly);
    expect(pl.revenue.total.toFixed(2)).toBe('50000.00');
    expect(pl.operatingExpenses.total.toFixed(2)).toBe('0.00');
    expect(pl.netProfit.toFixed(2)).toBe('50000.00');
  });

  it('builds a balance sheet that balances with current earnings', () => {
    const bs = buildBalanceSheet(accounts, allLines);
    expect(bs.balanced).toBe(true);
    expect(bs.assets.total.toFixed(2)).toBe('187000.00');
    expect(bs.liabilities.total.toFixed(2)).toBe('68000.00');
    expect(bs.equity.total.toFixed(2)).toBe('100000.00');
    expect(bs.currentEarnings.toFixed(2)).toBe('19000.00');
    expect(bs.totalLiabilitiesAndEquity.toFixed(2)).toBe('187000.00');
    expect(bs.equity.lines.map((l) => l.accountId)).not.toContain('sales');
  });

  it('computes direct-method cash flow with opening balance and classifications', () => {
    const cf = buildCashFlowStatement(accounts, entries);
    expect(cf.openingCash.toFixed(2)).toBe('0.00');
    expect(cf.operating.toFixed(2)).toBe('19000.00');
    expect(cf.investing.toFixed(2)).toBe('-25000.00');
    expect(cf.financing.toFixed(2)).toBe('140000.00');
    expect(cf.netCashFlow.toFixed(2)).toBe('134000.00');
    expect(cf.closingCash.toFixed(2)).toBe('134000.00');
    expect(cf.closingCashFromLedger.toFixed(2)).toBe('134000.00');
    expect(cf.balanced).toBe(true);

    const midMonth = buildCashFlowStatement(accounts, entries, { from: d('2026-01-15') });
    expect(midMonth.openingCash.toFixed(2)).toBe('100000.00');
    expect(midMonth.netCashFlow.toFixed(2)).toBe('34000.00');
    expect(midMonth.closingCash.toFixed(2)).toBe('134000.00');
    expect(midMonth.balanced).toBe(true);
  });

  it('computes net account balances and a running general ledger', () => {
    const balances = computeAccountBalances(accounts, allLines);
    const bank = balances.find((b) => b.accountId === 'bank');
    expect(bank?.signedBalance.toFixed(2)).toBe('133000.00');
    expect(bank?.normalBalanceAmount.toFixed(2)).toBe('133000.00');
    const sales = balances.find((b) => b.accountId === 'sales');
    expect(sales?.signedBalance.toFixed(2)).toBe('-50000.00');
    expect(sales?.normalBalanceAmount.toFixed(2)).toBe('50000.00');

    const gl = buildGeneralLedger({
      openingBalance: '1000',
      lines: [
        { entryId: 'x1', date: d('2026-02-01'), debit: '250', credit: '0' },
        { entryId: 'x2', date: d('2026-02-03'), debit: '0', credit: '100' },
      ],
    });
    expect(gl.rows.map((r) => r.runningBalance.toFixed(2))).toEqual(['1250.00', '1150.00']);
    expect(gl.closingBalance.toFixed(2)).toBe('1150.00');
  });

  it('ages receivables into buckets by days overdue', () => {
    const report = computeAging(
      [
        { id: 'i1', reference: 'INV-1', partyName: 'A', dueDate: d('2026-03-31'), total: '1000', paid: '200' },
        { id: 'i2', reference: 'INV-2', partyName: 'B', dueDate: d('2026-03-01'), total: '500', paid: '0' },
        { id: 'i3', reference: 'INV-3', partyName: 'C', dueDate: d('2026-01-30'), total: '300', paid: '0' },
        { id: 'i4', reference: 'INV-4', partyName: 'D', dueDate: d('2025-12-31'), total: '200', paid: '0' },
        { id: 'i5', reference: 'INV-5', partyName: 'E', dueDate: d('2025-12-01'), total: '100', paid: '0' },
        { id: 'i6', reference: 'INV-6', partyName: 'F', dueDate: d('2026-04-10'), total: '400', paid: '400' },
      ],
      d('2026-03-31'),
    );
    expect(report.rows).toHaveLength(5);
    const byId = Object.fromEntries(report.rows.map((r) => [r.id, r]));
    expect(byId.i1?.daysOverdue).toBe(0);
    expect(byId.i1?.bucket).toBe('Current');
    expect(byId.i1?.outstanding.toFixed(2)).toBe('800.00');
    expect(byId.i2?.bucket).toBe('1-30 days');
    expect(byId.i3?.bucket).toBe('31-60 days');
    expect(byId.i4?.bucket).toBe('61-90 days');
    expect(byId.i5?.bucket).toBe('91+ days');
    expect(report.totalOutstanding.toFixed(2)).toBe('1900.00');
    expect(report.buckets.find((b) => b.label === 'Current')?.total.toFixed(2)).toBe('800.00');
    expect(report.buckets.find((b) => b.label === '91+ days')?.total.toFixed(2)).toBe('100.00');
  });
});

describe('document and FX calculations', () => {
  it('calculates line, tax and document totals in decimal arithmetic', () => {
    const totals = calculateDocumentTotals([
      { quantity: '3', unitPrice: '19.99', taxRate: '16' },
      { quantity: '1', unitPrice: '100', taxRate: '0' },
    ]);
    expect(totals.lines[0]?.netAmount.toFixed(4)).toBe('59.9700');
    expect(totals.lines[0]?.taxAmount.toFixed(4)).toBe('9.5952');
    expect(totals.lines[0]?.grossAmount.toFixed(4)).toBe('69.5652');
    expect(totals.subtotal.toFixed(2)).toBe('159.97');
    expect(totals.taxAmount.toFixed(2)).toBe('9.60');
    expect(totals.total.toFixed(2)).toBe('169.57');
  });

  it('computes FX gain/loss for AR and AP settlements', () => {
    expect(calculateFxGainLoss({ carryingBase: '1000', settlementBase: '1050', side: 'AR' }).toFixed(2)).toBe('50.00');
    expect(calculateFxGainLoss({ carryingBase: '1000', settlementBase: '950', side: 'AR' }).toFixed(2)).toBe('-50.00');
    expect(calculateFxGainLoss({ carryingBase: '1000', settlementBase: '950', side: 'AP' }).toFixed(2)).toBe('50.00');
    expect(calculateFxGainLoss({ carryingBase: '1000', settlementBase: '1050', side: 'AP' }).toFixed(2)).toBe('-50.00');
    expect(fxGainLossOnSettlement({ originalBaseAmount: '800', settlementBaseAmount: '760' }).toFixed(2)).toBe('40.00');
  });
});
