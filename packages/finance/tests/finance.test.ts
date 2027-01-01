import { describe, expect, it } from 'vitest';
import {
  cashRunwayMonths,
  currentRatio,
  deriveFinancialSignals,
  explainVariance,
  grossMarginPercent,
  movingAverageForecast,
  netMarginPercent,
} from '../src/index';

describe('@yvonne/finance', () => {
  it('explains variance with sign, percentage and direction', () => {
    const up = explainVariance('1200', '1000');
    expect(up.absoluteChange.toFixed(2)).toBe('200.00');
    expect(up.percentChange?.toFixed(2)).toBe('20.00');
    expect(up.direction).toBe('increase');

    const fromZero = explainVariance('500', '0');
    expect(fromZero.percentChange).toBeNull();
    expect(fromZero.direction).toBe('increase');

    const flat = explainVariance('1000.00', '1000');
    expect(flat.direction).toBe('unchanged');
  });

  it('computes margins, ratios and runway safely', () => {
    expect(grossMarginPercent('1000', '400')?.toFixed(2)).toBe('60.00');
    expect(grossMarginPercent('0', '100')).toBeNull();
    expect(netMarginPercent('2000', '300')?.toFixed(2)).toBe('15.00');
    expect(currentRatio('1500', '500')?.toFixed(2)).toBe('3.00');
    expect(currentRatio('1500', '0')).toBeNull();
    expect(cashRunwayMonths('30000', '10000')?.toFixed(1)).toBe('3.0');
    expect(cashRunwayMonths('30000', '0')).toBeNull();
  });

  it('projects a transparent moving average forecast', () => {
    const forecast = movingAverageForecast(['100', '200', '300'], { window: 3 });
    expect(forecast).toHaveLength(3);
    expect(forecast[0]?.toFixed(2)).toBe('200.00');
    expect(forecast[1]?.toFixed(2)).toBe('233.33');
  });

  it('derives grounded financial signals from recorded figures', () => {
    const signals = deriveFinancialSignals({
      baseCurrency: 'KES',
      overdueReceivablesCount: 2,
      overdueReceivablesAmount: '15000',
      overduePayablesCount: 1,
      overduePayablesAmount: '50000',
      cashPosition: '10000',
      netProfitPeriod: '-5000',
      pendingApprovalsCount: 1,
      unreconciledBankTransactions: 3,
    });
    const codes = signals.map((s) => s.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'OVERDUE_RECEIVABLES',
        'OVERDUE_PAYABLES',
        'PENDING_APPROVALS',
        'UNRECONCILED_BANKING',
        'PERIOD_LOSS',
      ]),
    );
    expect(signals.find((s) => s.code === 'OVERDUE_PAYABLES')?.severity).toBe('critical');
    expect(signals.some((s) => s.detail.includes('15000.00 KES'))).toBe(true);

    const clear = deriveFinancialSignals({
      baseCurrency: 'USD',
      overdueReceivablesCount: 0,
      overdueReceivablesAmount: '0',
      overduePayablesCount: 0,
      overduePayablesAmount: '0',
      cashPosition: '500',
      netProfitPeriod: '100',
      pendingApprovalsCount: 0,
      unreconciledBankTransactions: 0,
    });
    expect(clear.map((s) => s.code)).toEqual(['ALL_CLEAR']);
  });
});
