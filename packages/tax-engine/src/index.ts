import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

/**
 * Jurisdiction registry.
 *
 * IMPORTANT: Yvonne ships jurisdiction *architecture* and configurable tax
 * rates. It does NOT embed statutory tax rates, thresholds or filing deadlines
 * as authoritative rules. Every jurisdiction profile below is marked
 * `validated: false` until its rules have been independently reviewed and
 * configured for a business. Never claim tax compliance for a jurisdiction
 * whose profile is not validated.
 */
export interface JurisdictionProfile {
  code: string;
  name: string;
  currency: string;
  reportingFramework: string;
  taxTypes: string[];
  /** True only after independent validation of statutory rules for production use. */
  validated: boolean;
  notes: string;
}

export const JURISDICTIONS: Record<string, JurisdictionProfile> = {
  KE: {
    code: 'KE',
    name: 'Kenya',
    currency: 'KES',
    reportingFramework: 'IFRS',
    taxTypes: ['VAT', 'PAYE', 'CIT', 'WHT'],
    validated: false,
    notes:
      'Initial implementation jurisdiction. VAT return aggregation is available from recorded invoices and bills. Statutory rates, PAYE bands, reliefs and filing deadlines are not embedded — configure verified rates under Tax and validate with a qualified tax professional before filing.',
  },
  US: {
    code: 'US',
    name: 'United States',
    currency: 'USD',
    reportingFramework: 'US GAAP',
    taxTypes: ['SALES_TAX', 'CIT'],
    validated: false,
    notes:
      'Federal and state tax workflows are configurable architecture only. State sales tax nexus rules are not implemented.',
  },
  GB: {
    code: 'GB',
    name: 'United Kingdom',
    currency: 'GBP',
    reportingFramework: 'IFRS / UK GAAP',
    taxTypes: ['VAT', 'CIT'],
    validated: false,
    notes:
      'VAT and Making Tax Digital integration architecture only. No digital link submission is implemented.',
  },
  EU: {
    code: 'EU',
    name: 'European Union',
    currency: 'EUR',
    reportingFramework: 'IFRS / local GAAP',
    taxTypes: ['VAT'],
    validated: false,
    notes:
      'EU VAT architecture exists; country-specific VAT rules and e-invoicing mandates are not implemented.',
  },
};

export function getJurisdictionProfile(code: string): JurisdictionProfile | undefined {
  return JURISDICTIONS[code.toUpperCase()];
}

export interface TaxRateRecord {
  code: string;
  name: string;
  rate: DecimalInput;
  taxType: string;
  jurisdictionCode: string;
  effectiveFrom: Date | string;
  effectiveTo?: Date | string | null;
  isActive?: boolean;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Resolve the tax rate effective on a given date (effectiveFrom inclusive, effectiveTo inclusive). */
export function resolveEffectiveTaxRate(
  rates: TaxRateRecord[],
  params: { taxType: string; jurisdictionCode?: string; onDate: Date | string; code?: string },
): TaxRateRecord | null {
  const on = toDate(params.onDate);
  const candidates = rates.filter((rate) => {
    if (rate.isActive === false) return false;
    if (rate.taxType !== params.taxType) return false;
    if (params.jurisdictionCode && rate.jurisdictionCode.toUpperCase() !== params.jurisdictionCode.toUpperCase()) {
      return false;
    }
    if (params.code && rate.code !== params.code) return false;
    const from = toDate(rate.effectiveFrom);
    if (from.getTime() > on.getTime()) return false;
    if (rate.effectiveTo) {
      const to = toDate(rate.effectiveTo);
      if (to.getTime() < on.getTime()) return false;
    }
    return true;
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => toDate(b.effectiveFrom).getTime() - toDate(a.effectiveFrom).getTime());
  return candidates[0]!;
}

export function calculateTax(amount: DecimalInput, ratePercent: DecimalInput): Decimal {
  return roundLedger(dec(amount).times(dec(ratePercent)).dividedBy(100));
}

export interface VatReturnSummary {
  taxType: 'VAT';
  outputVat: Decimal;
  inputVat: Decimal;
  /** Positive = payable to the authority; negative = credit carried forward. */
  netPayable: Decimal;
  creditCarryForward: Decimal;
}

export function calculateVatReturn(params: {
  outputVat: DecimalInput;
  inputVat: DecimalInput;
}): VatReturnSummary {
  const outputVat = roundLedger(params.outputVat);
  const inputVat = roundLedger(params.inputVat);
  const net = roundLedger(outputVat.minus(inputVat));
  return {
    taxType: 'VAT',
    outputVat,
    inputVat,
    netPayable: net.gt(0) ? net : new Decimal(0),
    creditCarryForward: net.lt(0) ? net.abs() : new Decimal(0),
  };
}

export type ReturnComputation =
  | { supported: true; taxType: 'VAT'; summary: VatReturnSummary }
  | { supported: false; taxType: string; reason: string };

/**
 * Compute a draft tax return from recorded base-currency figures.
 * Only VAT is computed from recorded invoices and bills. Other taxes require
 * validated statutory tables and are deliberately not estimated.
 */
export function computeDraftReturn(params: {
  taxType: string;
  outputVat?: DecimalInput;
  inputVat?: DecimalInput;
}): ReturnComputation {
  if (params.taxType === 'VAT') {
    return {
      supported: true,
      taxType: 'VAT',
      summary: calculateVatReturn({
        outputVat: params.outputVat ?? 0,
        inputVat: params.inputVat ?? 0,
      }),
    };
  }
  return {
    supported: false,
    taxType: params.taxType,
    reason:
      `Automated ${params.taxType} computation is not available: statutory tables for this tax type ` +
      'have not been independently validated and configured. Configure verified rates and obtain ' +
      'professional review before filing.',
  };
}
