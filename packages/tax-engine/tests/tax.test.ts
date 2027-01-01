import { describe, expect, it } from 'vitest';
import {
  JURISDICTIONS,
  calculateTax,
  calculateVatReturn,
  computeDraftReturn,
  getJurisdictionProfile,
  resolveEffectiveTaxRate,
  type TaxRateRecord,
} from '../src/index';

const rates: TaxRateRecord[] = [
  { code: 'VAT16', name: 'Standard VAT 16%', rate: '16', taxType: 'VAT', jurisdictionCode: 'KE', effectiveFrom: '2024-01-01' },
  { code: 'VAT8', name: 'Reduced VAT 8%', rate: '8', taxType: 'VAT', jurisdictionCode: 'KE', effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30' },
  { code: 'OLD', name: 'Old VAT', rate: '14', taxType: 'VAT', jurisdictionCode: 'KE', effectiveFrom: '2020-01-01', effectiveTo: '2023-12-31', isActive: false },
];

describe('@yvonne/tax-engine', () => {
  it('ships jurisdiction profiles explicitly marked unvalidated', () => {
    expect(JURISDICTIONS.KE?.validated).toBe(false);
    expect(JURISDICTIONS.US?.validated).toBe(false);
    expect(JURISDICTIONS.GB?.validated).toBe(false);
    expect(getJurisdictionProfile('ke')?.currency).toBe('KES');
    // No embedded statutory rate tables.
    for (const profile of Object.values(JURISDICTIONS)) {
      expect(JSON.stringify(profile)).not.toMatch(/\b16\b|\b30\b|\b1\.5\b/);
    }
  });

  it('resolves the effective rate on a date and ignores inactive or out-of-range rates', () => {
    expect(resolveEffectiveTaxRate(rates, { taxType: 'VAT', onDate: '2025-12-31' })?.code).toBe('VAT16');
    expect(resolveEffectiveTaxRate(rates, { taxType: 'VAT', onDate: '2026-03-01' })?.code).toBe('VAT8');
    expect(resolveEffectiveTaxRate(rates, { taxType: 'VAT', onDate: '2026-07-01' })?.code).toBe('VAT16');
    expect(resolveEffectiveTaxRate(rates, { taxType: 'VAT', jurisdictionCode: 'GB', onDate: '2026-03-01' })).toBeNull();
    expect(resolveEffectiveTaxRate([{ ...rates[0]!, effectiveFrom: '2024-01-01', isActive: false }], { taxType: 'VAT', onDate: '2025-01-01' })).toBeNull();
  });

  it('computes tax and VAT returns deterministically', () => {
    expect(calculateTax('1250.50', '16').toFixed(2)).toBe('200.08');
    const payable = calculateVatReturn({ outputVat: '16000', inputVat: '9500.50' });
    expect(payable.netPayable.toFixed(2)).toBe('6499.50');
    expect(payable.creditCarryForward.toFixed(2)).toBe('0.00');

    const credit = calculateVatReturn({ outputVat: '5000', inputVat: '7200' });
    expect(credit.netPayable.toFixed(2)).toBe('0.00');
    expect(credit.creditCarryForward.toFixed(2)).toBe('2200.00');
  });

  it('computes VAT draft returns but refuses to estimate unsupported taxes', () => {
    const vat = computeDraftReturn({ taxType: 'VAT', outputVat: '1000', inputVat: '400' });
    expect(vat.supported).toBe(true);
    if (vat.supported) expect(vat.summary.netPayable.toFixed(2)).toBe('600.00');

    for (const taxType of ['PAYE', 'CIT', 'WHT', 'SALES_TAX']) {
      const draft = computeDraftReturn({ taxType });
      expect(draft.supported).toBe(false);
      if (!draft.supported) {
        expect(draft.reason).toContain('not been independently validated');
      }
    }
  });
});
