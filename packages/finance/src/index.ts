import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

export interface Variance {
  current: Decimal;
  previous: Decimal;
  absoluteChange: Decimal;
  /** Percent change; null when previous is zero (undefined percentage). */
  percentChange: Decimal | null;
  direction: 'increase' | 'decrease' | 'unchanged';
}

export function explainVariance(currentInput: DecimalInput, previousInput: DecimalInput): Variance {
  const current = roundLedger(currentInput);
  const previous = roundLedger(previousInput);
  const absoluteChange = roundLedger(current.minus(previous));
  const percentChange = previous.isZero()
    ? null
    : current.minus(previous).dividedBy(previous.abs()).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const direction = absoluteChange.gt(0) ? 'increase' : absoluteChange.lt(0) ? 'decrease' : 'unchanged';
  return { current, previous, absoluteChange, percentChange, direction };
}

export function grossMarginPercent(revenue: DecimalInput, costOfSales: DecimalInput): Decimal | null {
  const rev = dec(revenue);
  if (rev.isZero()) return null;
  return roundLedger(rev.minus(dec(costOfSales)).dividedBy(rev).times(100));
}

export function netMarginPercent(revenue: DecimalInput, netProfit: DecimalInput): Decimal | null {
  const rev = dec(revenue);
  if (rev.isZero()) return null;
  return roundLedger(dec(netProfit).dividedBy(rev).times(100));
}

export function currentRatio(currentAssets: DecimalInput, currentLiabilities: DecimalInput): Decimal | null {
  const liab = dec(currentLiabilities);
  if (liab.isZero()) return null;
  return dec(currentAssets).dividedBy(liab).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** Months of runway at the given average monthly net burn. Null if not burning cash. */
export function cashRunwayMonths(cashBalance: DecimalInput, monthlyNetBurn: DecimalInput): Decimal | null {
  const burn = dec(monthlyNetBurn);
  if (burn.lte(0)) return null;
  return dec(cashBalance).dividedBy(burn).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
}

/**
 * Deterministic moving-average forecast over the last `window` observations.
 * This is a transparent arithmetic projection, not a guarantee.
 */
export function movingAverageForecast(
  historical: DecimalInput[],
  options: { window?: number } = {},
): Decimal[] {
  const window = Math.max(1, options.window ?? 3);
  const values = historical.map((v) => dec(v));
  const forecasts: Decimal[] = [];
  let working = [...values];
  for (let i = 0; i < window; i += 1) {
    const recent = working.slice(-window);
    const avg = recent.reduce((acc, v) => acc.plus(v), new Decimal(0)).dividedBy(recent.length || 1);
    const next = roundLedger(avg);
    forecasts.push(next);
    working = [...working, next];
  }
  return forecasts;
}

export interface FinancialSignalInput {
  baseCurrency: string;
  overdueReceivablesCount: number;
  overdueReceivablesAmount: DecimalInput;
  overduePayablesCount: number;
  overduePayablesAmount: DecimalInput;
  cashPosition: DecimalInput;
  netProfitPeriod: DecimalInput;
  pendingApprovalsCount: number;
  unreconciledBankTransactions: number;
  missingDocumentInvoices?: number;
}

export interface FinancialSignal {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
  action?: string;
}

/**
 * Produce grounded, deterministic recommendations from real recorded figures.
 * No external data or speculation is used.
 */
export function deriveFinancialSignals(input: FinancialSignalInput): FinancialSignal[] {
  const signals: FinancialSignal[] = [];
  const overdueReceivables = dec(input.overdueReceivablesAmount);
  const overduePayables = dec(input.overduePayablesAmount);
  const cash = dec(input.cashPosition);
  const netProfit = dec(input.netProfitPeriod);

  if (input.overdueReceivablesCount > 0 && overdueReceivables.gt(0)) {
    signals.push({
      code: 'OVERDUE_RECEIVABLES',
      severity: overdueReceivables.gt(cash.abs()) && cash.gte(0) ? 'warning' : 'info',
      title: `${input.overdueReceivablesCount} overdue customer invoice${input.overdueReceivablesCount === 1 ? '' : 's'}`,
      detail: `${overdueReceivables.toFixed(2)} ${input.baseCurrency} is past due. Oldest balances are listed in the receivables aging report.`,
      action: 'Review aged receivables and prepare payment reminders for approval.',
    });
  }
  if (input.overduePayablesCount > 0 && overduePayables.gt(0)) {
    signals.push({
      code: 'OVERDUE_PAYABLES',
      severity: overduePayables.gt(cash) ? 'critical' : 'warning',
      title: `${input.overduePayablesCount} overdue supplier bill${input.overduePayablesCount === 1 ? '' : 's'}`,
      detail: `${overduePayables.toFixed(2)} ${input.baseCurrency} is past due against a recorded cash position of ${cash.toFixed(2)} ${input.baseCurrency}.`,
      action: 'Review payables and schedule approved payments.',
    });
  }
  if (input.pendingApprovalsCount > 0) {
    signals.push({
      code: 'PENDING_APPROVALS',
      severity: 'info',
      title: `${input.pendingApprovalsCount} approval request${input.pendingApprovalsCount === 1 ? '' : 's'} waiting`,
      detail: 'Actions requiring human approval are paused until an authorized approver decides.',
      action: 'Open Approvals to review the requests.',
    });
  }
  if (input.unreconciledBankTransactions > 0) {
    signals.push({
      code: 'UNRECONCILED_BANKING',
      severity: 'info',
      title: `${input.unreconciledBankTransactions} bank transaction${input.unreconciledBankTransactions === 1 ? '' : 's'} unreconciled`,
      detail: 'Bank transactions are imported but not yet matched to ledger entries.',
      action: 'Review Banking to match or reconcile transactions.',
    });
  }
  if (netProfit.lt(0)) {
    signals.push({
      code: 'PERIOD_LOSS',
      severity: 'warning',
      title: 'Recorded net loss for the selected period',
      detail: `Posted income and expenses produce a net loss of ${netProfit.abs().toFixed(2)} ${input.baseCurrency}.`,
      action: 'Review the income statement and largest expense categories.',
    });
  }
  if ((input.missingDocumentInvoices ?? 0) > 0) {
    signals.push({
      code: 'MISSING_DOCUMENTS',
      severity: 'info',
      title: `${input.missingDocumentInvoices} supplier bill${input.missingDocumentInvoices === 1 ? '' : 's'} without a supporting document`,
      detail: 'Missing source documents weaken the audit trail.',
      action: 'Upload supporting documents in Documents and link them to bills.',
    });
  }
  if (signals.length === 0) {
    signals.push({
      code: 'ALL_CLEAR',
      severity: 'info',
      title: 'No urgent financial signals detected',
      detail: 'No overdue balances, pending approvals or unreconciled transactions were found in the recorded data.',
    });
  }
  return signals;
}
