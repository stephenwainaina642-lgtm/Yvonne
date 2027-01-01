import { describe, expect, it } from 'vitest';
import {
  AppError,
  Errors,
  dec,
  formatDateOnly,
  generateToken,
  isAppError,
  isDateOnlyString,
  monthPeriods,
  parseDateOnly,
  percentOf,
  roundCurrency,
  roundLedger,
  sha256Hex,
  slugify,
  sum,
  timingSafeEqualStrings,
} from '../src/index';

describe('@yvonne/shared', () => {
  it('rounds decimal money deterministically (half-up) without float drift', () => {
    expect(roundLedger('1.00005').toFixed(4)).toBe('1.0001');
    expect(roundLedger('0.1').plus(dec('0.2')).toFixed(4)).toBe('0.3000');
    expect(roundCurrency('2.345').toFixed(2)).toBe('2.35');
    expect(percentOf('1000', '16').toFixed(4)).toBe('160.0000');
    expect(sum(['0.1', '0.2', '0.3']).toFixed(1)).toBe('0.6');
  });

  it('rejects non-finite numeric input', () => {
    expect(() => dec(Number.NaN)).toThrow();
    expect(() => dec(Number.POSITIVE_INFINITY)).toThrow();
  });

  it('formats dates as UTC date-only values and validates calendar dates', () => {
    expect(isDateOnlyString('2026-02-28')).toBe(true);
    expect(isDateOnlyString('2026-02-30')).toBe(false);
    expect(isDateOnlyString('2026-2-3')).toBe(false);
    expect(formatDateOnly(parseDateOnly('2026-12-31'))).toBe('2026-12-31');
    expect(() => parseDateOnly('2026-13-01')).toThrow();
  });

  it('builds 12 consecutive monthly periods across year boundaries', () => {
    const periods = monthPeriods(2025, 7, 12);
    expect(periods).toHaveLength(12);
    expect(formatDateOnly(periods[0]!.startDate)).toBe('2025-07-01');
    expect(formatDateOnly(periods[5]!.endDate)).toBe('2025-12-31');
    expect(formatDateOnly(periods[6]!.startDate)).toBe('2026-01-01');
    expect(formatDateOnly(periods[11]!.endDate)).toBe('2026-06-30');
  });

  it('generates URL-safe opaque tokens and stable hashes', () => {
    const token = generateToken(24);
    expect(token.length).toBeGreaterThan(20);
    expect(token).not.toContain('+');
    expect(sha256Hex('abc')).toBe(sha256Hex(Buffer.from('abc')));
    expect(timingSafeEqualStrings('same', 'same')).toBe(true);
    expect(timingSafeEqualStrings('same', 'diff')).toBe(false);
    expect(slugify('Nairobi Coffee & Co.')).toBe('nairobi-coffee-co');
  });

  it('constructs structured AppErrors', () => {
    const err = Errors.notFound('Invoice');
    expect(err).toBeInstanceOf(AppError);
    expect(isAppError(err)).toBe(true);
    expect(err.status).toBe(404);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toBe('Invoice not found');
    expect(Errors.notConfigured('Voice').status).toBe(503);
  });
});
