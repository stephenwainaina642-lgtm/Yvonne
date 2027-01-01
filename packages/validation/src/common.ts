import { z } from 'zod';

const DECIMAL_RE = /^-?\d{1,15}(\.\d{1,4})?$/;
const RATE_RE = /^\d{1,3}(\.\d{1,8})?$/;
const DECIMAL_8_RE = /^-?\d{1,15}(\.\d{1,8})?$/;
export const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const idSchema = z.string().trim().min(1).max(64);

export const dateOnlySchema = z
  .string()
  .regex(DATE_ONLY_RE, 'Expected a date in YYYY-MM-DD format')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number) as [number, number, number];
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, 'Invalid calendar date');

export const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code');

export const optionalCurrencySchema = currencySchema.optional();

const decimalInput = z.union([z.string(), z.number().finite()]).transform((v) => String(v));

export const decimalSchema = decimalInput.refine(
  (v) => DECIMAL_RE.test(v),
  'Expected a decimal with up to 4 decimal places',
);

export const positiveDecimalSchema = decimalInput.refine(
  (v) => DECIMAL_RE.test(v) && Number(v) > 0,
  'Expected a positive decimal amount',
);

export const nonNegativeDecimalSchema = decimalInput.refine(
  (v) => DECIMAL_RE.test(v) && Number(v) >= 0,
  'Expected a zero or positive decimal amount',
);

export const exchangeRateSchema = decimalInput.refine(
  (v) => DECIMAL_8_RE.test(v) && Number(v) > 0,
  'Exchange rate must be a positive decimal',
);

export const percentSchema = decimalInput.refine(
  (v) => RATE_RE.test(v) && Number(v) >= 0 && Number(v) <= 100,
  'Rate must be between 0 and 100',
);

export const optionalEmailSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().toLowerCase().email('Invalid email address').max(254).optional(),
);

export const emailSchema = z.string().trim().toLowerCase().email('Invalid email address').max(254);

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), {
    message: 'Password must include upper-case, lower-case and numeric characters',
  });

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const dateRangeSchema = z
  .object({
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: '"from" must be on or before "to"',
    path: ['from'],
  });

export const sortOrderSchema = z.enum(['asc', 'desc']).default('desc');

export function parseDateRange(
  range: { from?: string; to?: string },
  defaults: { from: string; to: string },
): { from: Date; to: Date } {
  const fromStr = range.from ?? defaults.from;
  const toStr = range.to ?? defaults.to;
  const from = new Date(`${fromStr}T00:00:00.000Z`);
  const to = new Date(`${toStr}T00:00:00.000Z`);
  return { from, to };
}

export { z };
