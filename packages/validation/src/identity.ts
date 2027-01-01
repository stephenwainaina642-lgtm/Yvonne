import { z } from 'zod';
import {
  currencySchema,
  dateOnlySchema,
  emailSchema,
  idSchema,
  paginationSchema,
  passwordSchema,
  sortOrderSchema,
} from './common';

// ───────────────────────────────── Auth ──────────────────────────────────────

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: emailSchema,
  password: passwordSchema,
  organizationName: z.string().trim().min(2).max(120).optional(),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .default('KE'),
  baseCurrency: currencySchema.default('KES'),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  currentPassword: z.string().max(128).optional(),
  newPassword: passwordSchema.optional(),
});

// ───────────────────────────── Organizations ─────────────────────────────────

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .default('KE'),
  baseCurrency: currencySchema.default('KES'),
  timezone: z.string().trim().min(2).max(64).default('Africa/Nairobi'),
});

export const updateOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  baseCurrency: currencySchema.optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
});

export const inviteMemberSchema = z.object({
  email: emailSchema,
  roleKey: z.string().trim().min(2).max(60),
  businessIds: z.array(idSchema).max(50).optional(),
});

export const updateMemberSchema = z.object({
  roleKey: z.string().trim().min(2).max(60).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  businessIds: z.array(idSchema).max(50).optional(),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(10).max(256),
  name: z.string().trim().min(2).max(120).optional(),
  password: passwordSchema.optional(),
});

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(2).max(80),
  scopes: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  expiresAt: z.string().datetime().optional(),
});

// ─────────────────────────────── Businesses ──────────────────────────────────

export const createBusinessSchema = z.object({
  name: z.string().trim().min(2).max(160),
  legalName: z.string().trim().max(200).optional(),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  baseCurrency: currencySchema.optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  taxId: z.string().trim().max(60).optional(),
  address: z.string().trim().max(300).optional(),
  industry: z.string().trim().max(120).optional(),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).default(1),
});

export const updateBusinessSchema = createBusinessSchema.partial().omit({ fiscalYearStartMonth: true }).extend({
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
});

// ─────────────────────────────── Accounts ────────────────────────────────────

export const createAccountSchema = z.object({
  code: z.string().trim().regex(/^[0-9A-Za-z.-]{2,20}$/, 'Account code must be 2-20 alphanumeric characters'),
  name: z.string().trim().min(2).max(160),
  type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']),
  normalBalance: z.enum(['DEBIT', 'CREDIT']).optional(),
  subtype: z.string().trim().max(60).optional(),
  description: z.string().trim().max(400).optional(),
});

export const updateAccountSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  subtype: z.string().trim().max(60).optional(),
  description: z.string().trim().max(400).optional(),
  isActive: z.boolean().optional(),
});

// ──────────────────────────────── Journals ──────────────────────────────────

export const journalLineInputSchema = z.object({
  accountId: idSchema,
  description: z.string().trim().max(300).optional(),
  debit: z.union([z.string(), z.number().finite()]).default('0'),
  credit: z.union([z.string(), z.number().finite()]).default('0'),
  customerId: idSchema.optional(),
  supplierId: idSchema.optional(),
});

export const createJournalSchema = z.object({
  date: dateOnlySchema,
  description: z.string().trim().min(3).max(500),
  reference: z.string().trim().max(120).optional(),
  currency: currencySchema.optional(),
  exchangeRate: z.union([z.string(), z.number().finite()]).default('1'),
  branchId: idSchema.optional(),
  lines: z.array(journalLineInputSchema).min(2, 'A journal needs at least two lines').max(200),
  post: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const postJournalSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const reverseJournalSchema = z.object({
  date: dateOnlySchema,
  reason: z.string().trim().min(3).max(500),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const journalListQuerySchema = paginationSchema.extend({
  status: z.enum(['DRAFT', 'POSTED', 'REVERSED', 'VOID']).optional(),
  source: z
    .enum([
      'MANUAL',
      'INVOICE',
      'CREDIT_NOTE',
      'PAYMENT',
      'BILL',
      'SUPPLIER_PAYMENT',
      'EXPENSE',
      'PAYROLL',
      'DEPRECIATION',
      'REVERSAL',
      'OPENING_BALANCE',
      'INTEGRATION',
      'TAX',
    ])
    .optional(),
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
  search: z.string().trim().max(120).optional(),
  order: sortOrderSchema,
});

export const generalLedgerQuerySchema = z.object({
  accountId: idSchema.optional(),
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
});

export const reportQuerySchema = z
  .object({
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
    comparative: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((v) => v === true || v === 'true')
      .default(false),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: '"from" must be on or before "to"',
    path: ['from'],
  });

export const periodCloseSchema = z.object({
  periodId: idSchema,
  note: z.string().trim().max(300).optional(),
});

export type CreateJournalInput = z.infer<typeof createJournalSchema>;
export type JournalLineInput = z.infer<typeof journalLineInputSchema>;
export type ReportQuery = z.infer<typeof reportQuerySchema>;
