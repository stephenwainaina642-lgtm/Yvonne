import Decimal from 'decimal.js';

// Deterministic high-precision arithmetic for all monetary calculations.
// Never use JavaScript floating point for authoritative financial math.
Decimal.set({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -20,
  toExpPos: 30,
});

export { Decimal };
export type DecimalInput = string | number | Decimal;
export type MoneyInput = DecimalInput;

/** Ledger amounts are stored with 4 decimal places to support FX conversions. */
export const LEDGER_SCALE = 4;

export function dec(value: DecimalInput): Decimal {
  const d = value instanceof Decimal ? value : new Decimal(value);
  if (!d.isFinite()) {
    throw new Error('Invalid numeric value: expected a finite number');
  }
  return d;
}

/** Round to ledger precision (4 dp, half-up). */
export function roundLedger(value: DecimalInput): Decimal {
  return dec(value).toDecimalPlaces(LEDGER_SCALE, Decimal.ROUND_HALF_UP);
}

/** Round to a currency presentation precision (default 2 dp, half-up). */
export function roundCurrency(value: DecimalInput, decimals = 2): Decimal {
  return dec(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
}

export function isZero(value: DecimalInput): boolean {
  return roundLedger(value).isZero();
}

export function sum(values: Iterable<DecimalInput>): Decimal {
  let total = new Decimal(0);
  for (const v of values) total = total.plus(dec(v));
  return total;
}

export function percentOf(amount: DecimalInput, ratePercent: DecimalInput): Decimal {
  return roundLedger(dec(amount).times(dec(ratePercent)).dividedBy(100));
}

export function normalizeCurrency(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidCurrencyCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(code);
}

/** Serialize a decimal for API transport without floating point loss. */
export function decimalToString(value: DecimalInput, decimals?: number): string {
  const d = decimals === undefined ? dec(value) : dec(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  return d.toFixed();
}

export function formatMoney(
  value: DecimalInput,
  currency: string,
  locale = 'en-KE',
  options: { compact?: boolean; showDecimals?: boolean } = {},
): string {
  const amount = roundCurrency(value).toNumber();
  const code = normalizeCurrency(currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: options.showDecimals === false ? 0 : 2,
      maximumFractionDigits: options.compact ? 0 : 2,
      notation: options.compact ? 'compact' : 'standard',
    }).format(amount);
  } catch {
    return `${code} ${amount.toLocaleString(locale || 'en', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
}

export function formatNumber(value: DecimalInput, locale = 'en-KE', decimals = 2): string {
  return dec(value).toNumber().toLocaleString(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
