import { z } from 'zod';
import {
  currencySchema,
  dateOnlySchema,
  exchangeRateSchema,
  idSchema,
  nonNegativeDecimalSchema,
  optionalEmailSchema,
  paginationSchema,
  percentSchema,
  positiveDecimalSchema,
  sortOrderSchema,
} from './common';

// ─────────────────────────────── Customers ───────────────────────────────────

export const createCustomerSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: optionalEmailSchema,
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
  taxId: z.string().trim().max(60).optional(),
  currency: currencySchema.optional(),
  creditLimit: nonNegativeDecimalSchema.optional(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
});

export const updateCustomerSchema = createCustomerSchema.partial().extend({
  isActive: z.boolean().optional(),
});

// ──────────────────────────────── Invoices ───────────────────────────────────

export const invoiceLineSchema = z.object({
  accountId: idSchema,
  description: z.string().trim().min(1).max(300),
  quantity: positiveDecimalSchema.default('1'),
  unitPrice: nonNegativeDecimalSchema,
  taxRate: percentSchema.default('0'),
});

export const createInvoiceSchema = z
  .object({
    customerId: idSchema,
    invoiceNumber: z.string().trim().min(1).max(40).optional(),
    issueDate: dateOnlySchema,
    dueDate: dateOnlySchema,
    currency: currencySchema.optional(),
    exchangeRate: exchangeRateSchema.default('1'),
    lines: z.array(invoiceLineSchema).min(1).max(100),
    notes: z.string().trim().max(1000).optional(),
    saveAsDraft: z.boolean().default(false),
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
  })
  .refine((v) => v.dueDate >= v.issueDate, {
    message: 'Due date must be on or after the issue date',
    path: ['dueDate'],
  });

export const recordCustomerPaymentSchema = z.object({
  invoiceId: idSchema.optional(),
  amount: positiveDecimalSchema,
  date: dateOnlySchema,
  method: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CARD', 'CHEQUE', 'OTHER']),
  reference: z.string().trim().max(120).optional(),
  bankAccountId: idSchema.optional(),
  depositAccountId: idSchema.optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const invoiceListQuerySchema = paginationSchema.extend({
  status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID']).optional(),
  customerId: idSchema.optional(),
  search: z.string().trim().max(120).optional(),
  order: sortOrderSchema,
});

// ──────────────────────────────── Suppliers ──────────────────────────────────

export const createSupplierSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: optionalEmailSchema,
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
  taxId: z.string().trim().max(60).optional(),
  currency: currencySchema.optional(),
  bankDetailsMasked: z.string().trim().max(120).optional(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
});

export const updateSupplierSchema = createSupplierSchema.partial().extend({
  isActive: z.boolean().optional(),
});

// ────────────────────────────────── Bills ────────────────────────────────────

export const billLineSchema = z.object({
  accountId: idSchema,
  description: z.string().trim().min(1).max(300),
  quantity: positiveDecimalSchema.default('1'),
  unitPrice: nonNegativeDecimalSchema,
  taxRate: percentSchema.default('0'),
});

export const createBillSchema = z
  .object({
    supplierId: idSchema,
    billNumber: z.string().trim().min(1).max(40).optional(),
    supplierInvoiceNumber: z.string().trim().max(80).optional(),
    issueDate: dateOnlySchema,
    dueDate: dateOnlySchema,
    currency: currencySchema.optional(),
    exchangeRate: exchangeRateSchema.default('1'),
    lines: z.array(billLineSchema).min(1).max(100),
    notes: z.string().trim().max(1000).optional(),
    documentId: idSchema.optional(),
    saveAsDraft: z.boolean().default(false),
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
  })
  .refine((v) => v.dueDate >= v.issueDate, {
    message: 'Due date must be on or after the issue date',
    path: ['dueDate'],
  });

export const recordSupplierPaymentSchema = z.object({
  billId: idSchema.optional(),
  amount: positiveDecimalSchema,
  date: dateOnlySchema,
  method: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CARD', 'CHEQUE', 'OTHER']),
  reference: z.string().trim().max(120).optional(),
  bankAccountId: idSchema.optional(),
  paymentAccountId: idSchema.optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const billListQuerySchema = paginationSchema.extend({
  status: z.enum(['DRAFT', 'ENTERED', 'PARTIALLY_PAID', 'PAID', 'VOID']).optional(),
  supplierId: idSchema.optional(),
  search: z.string().trim().max(120).optional(),
  order: sortOrderSchema,
});

// ───────────────────────────────── Expenses ──────────────────────────────────

export const createExpenseSchema = z.object({
  supplierId: idSchema.optional(),
  categoryAccountId: idSchema,
  date: dateOnlySchema,
  description: z.string().trim().min(2).max(300),
  amount: positiveDecimalSchema,
  taxAmount: nonNegativeDecimalSchema.default('0'),
  currency: currencySchema.optional(),
  exchangeRate: exchangeRateSchema.default('1'),
  paymentMethod: z
    .enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CARD', 'CHEQUE', 'OTHER'])
    .default('CASH'),
  paymentAccountId: idSchema.optional(),
  documentId: idSchema.optional(),
  submit: z.boolean().default(false),
});

export const expenseListQuerySchema = paginationSchema.extend({
  status: z.enum(['DRAFT', 'APPROVED', 'POSTED', 'VOID']).optional(),
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
  order: sortOrderSchema,
});

// ──────────────────────────────── Banking ────────────────────────────────────

export const createBankAccountSchema = z.object({
  name: z.string().trim().min(2).max(120),
  bankName: z.string().trim().min(2).max(120),
  accountNumberMasked: z.string().trim().min(2).max(40),
  currency: currencySchema.optional(),
  glAccountId: idSchema,
  openingBalance: nonNegativeDecimalSchema.optional(),
});

export const importBankStatementSchema = z.object({
  bankAccountId: idSchema,
  fileName: z.string().trim().min(1).max(160).default('statement.csv'),
  csv: z.string().min(5).max(2_000_000),
});

export const matchBankTransactionSchema = z.object({
  journalEntryId: idSchema,
});

export const createReconciliationSchema = z
  .object({
    bankAccountId: idSchema,
    periodStart: dateOnlySchema,
    periodEnd: dateOnlySchema,
    statementOpeningBalance: z.union([z.string(), z.number().finite()]),
    statementClosingBalance: z.union([z.string(), z.number().finite()]),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.periodEnd >= v.periodStart, {
    message: 'periodEnd must be on or after periodStart',
    path: ['periodEnd'],
  });

// ─────────────────────────────── Documents ───────────────────────────────────

export const reviewDocumentSchema = z.object({
  type: z
    .enum([
      'SUPPLIER_INVOICE',
      'RECEIPT',
      'BANK_STATEMENT',
      'CUSTOMER_INVOICE',
      'PURCHASE_ORDER',
      'CREDIT_NOTE',
      'PAYROLL',
      'SUPPLIER_STATEMENT',
      'OTHER',
    ])
    .optional(),
  status: z.enum(['NEEDS_REVIEW', 'VERIFIED', 'REJECTED', 'ARCHIVED']).optional(),
  documentDate: dateOnlySchema.optional(),
  totalAmount: nonNegativeDecimalSchema.optional(),
  currency: currencySchema.optional(),
  supplierId: idSchema.optional(),
  customerId: idSchema.optional(),
  extractedData: z.record(z.unknown()).optional(),
  reviewNotes: z.string().trim().max(1000).optional(),
});

export const documentListQuerySchema = paginationSchema.extend({
  status: z
    .enum(['UPLOADED', 'SCANNING', 'EXTRACTING', 'NEEDS_REVIEW', 'VERIFIED', 'REJECTED', 'ARCHIVED'])
    .optional(),
  type: z
    .enum([
      'SUPPLIER_INVOICE',
      'RECEIPT',
      'BANK_STATEMENT',
      'CUSTOMER_INVOICE',
      'PURCHASE_ORDER',
      'CREDIT_NOTE',
      'PAYROLL',
      'SUPPLIER_STATEMENT',
      'OTHER',
    ])
    .optional(),
});

// ──────────────────────────────── Approvals ──────────────────────────────────

export const upsertApprovalPolicySchema = z.object({
  actionType: z.string().trim().min(3).max(80),
  executionClass: z.enum(['A', 'B', 'C']),
  autoApprove: z.boolean().default(false),
  thresholdAmount: nonNegativeDecimalSchema.optional(),
  currency: currencySchema.optional(),
  requiredPermission: z.string().trim().max(80).optional(),
  isActive: z.boolean().default(true),
});

export const createApprovalRequestSchema = z.object({
  actionType: z.string().trim().min(3).max(80),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(3).max(1000),
  reason: z.string().trim().max(500).optional(),
  amount: nonNegativeDecimalSchema.optional(),
  currency: currencySchema.optional(),
  payload: z.record(z.unknown()).default({}),
  evidence: z.record(z.unknown()).optional(),
  expiresAt: z.string().datetime().optional(),
});

export const approvalDecisionSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

export const approvalListQuerySchema = paginationSchema.extend({
  status: z
    .enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'EXECUTED', 'FAILED'])
    .optional(),
  actionType: z.string().trim().max(80).optional(),
});

// ─────────────────────────────── Integrations ────────────────────────────────

export const createIntegrationSchema = z.object({
  provider: z.enum(['NEXAPOS', 'BANK_FEED', 'MPESA', 'STRIPE', 'OTHER']),
  name: z.string().trim().min(2).max(80),
  config: z.record(z.unknown()).optional(),
  credentials: z.record(z.string().max(4000)).optional(),
});

export const updateIntegrationSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  status: z.enum(['CONNECTED', 'DISCONNECTED', 'ERROR']).optional(),
  config: z.record(z.unknown()).optional(),
  credentials: z.record(z.string().max(4000)).optional(),
});

// ──────────────────────────────── Payroll ────────────────────────────────────

export const createEmployeeSchema = z.object({
  employeeNumber: z.string().trim().min(1).max(40).optional(),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: optionalEmailSchema,
  phone: z.string().trim().max(40).optional(),
  position: z.string().trim().min(1).max(100),
  department: z.string().trim().max(100).optional(),
  hireDate: dateOnlySchema,
  baseSalary: positiveDecimalSchema,
  currency: currencySchema.optional(),
  payFrequency: z.enum(['MONTHLY', 'BIWEEKLY', 'WEEKLY']).default('MONTHLY'),
  taxId: z.string().trim().max(60).optional(),
  bankAccountMasked: z.string().trim().max(60).optional(),
});

export const updateEmployeeSchema = createEmployeeSchema.partial().extend({
  isActive: z.boolean().optional(),
  terminationDate: dateOnlySchema.optional(),
});

export const payrollAdjustmentSchema = z.object({
  employeeId: idSchema,
  additions: nonNegativeDecimalSchema.default('0'),
  deductions: nonNegativeDecimalSchema.default('0'),
});

export const createPayrollRunSchema = z
  .object({
    periodStart: dateOnlySchema,
    periodEnd: dateOnlySchema,
    payDate: dateOnlySchema,
    employeeIds: z.array(idSchema).min(1).optional(),
    adjustments: z.array(payrollAdjustmentSchema).max(500).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.periodEnd >= v.periodStart, {
    message: 'periodEnd must be on or after periodStart',
    path: ['periodEnd'],
  });

// ────────────────────────────────── Tax ──────────────────────────────────────

export const createTaxRateSchema = z.object({
  jurisdictionCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,6}$/, 'Use a jurisdiction code such as KE, US, GB or EU'),
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(2).max(120),
  rate: percentSchema,
  taxType: z.enum(['VAT', 'WHT', 'PAYE', 'CIT', 'SALES_TAX', 'OTHER']),
  effectiveFrom: dateOnlySchema,
  effectiveTo: dateOnlySchema.optional(),
  notes: z.string().trim().max(500).optional(),
});

export const createTaxReturnSchema = z
  .object({
    jurisdictionCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2,6}$/),
    taxType: z.enum(['VAT', 'WHT', 'PAYE', 'CIT', 'SALES_TAX', 'OTHER']),
    periodStart: dateOnlySchema,
    periodEnd: dateOnlySchema,
    dueDate: dateOnlySchema.optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.periodEnd >= v.periodStart, {
    message: 'periodEnd must be on or after periodStart',
    path: ['periodEnd'],
  });

export const createComplianceTaskSchema = z.object({
  jurisdictionCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,6}$/),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(600).optional(),
  dueDate: dateOnlySchema,
});

// ─────────────────────────────── Billing ─────────────────────────────────────

export const changeSubscriptionSchema = z.object({
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']).default('MONTHLY'),
});
