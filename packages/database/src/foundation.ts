import type { Prisma, PrismaClient } from '@prisma/client';
import { DEFAULT_CHART_OF_ACCOUNTS, SYSTEM_ACCOUNTS } from './chart-of-accounts';

type Db = PrismaClient | Prisma.TransactionClient;

function monthPeriods(startYear: number, startMonth: number, count: number) {
  const periods: Array<{ name: string; startDate: Date; endDate: Date }> = [];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 0; i < count; i += 1) {
    const monthIndex = startMonth - 1 + i;
    const year = startYear + Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    periods.push({
      name: `${monthNames[month]} ${year}`,
      startDate: new Date(Date.UTC(year, month, 1)),
      endDate: new Date(Date.UTC(year, month + 1, 0)),
    });
  }
  return periods;
}

/**
 * Create the default approval policies for a business.
 * Class B/C actions always start conservative (no auto-approval).
 */
export async function createDefaultApprovalPolicies(tx: Prisma.TransactionClient, businessId: string) {
  const policies: Array<{
    actionType: string;
    executionClass: 'A' | 'B' | 'C';
  }> = [
    { actionType: 'journal.post', executionClass: 'B' },
    { actionType: 'expense.post', executionClass: 'B' },
    { actionType: 'invoice.generate_recurring', executionClass: 'B' },
    { actionType: 'reconciliation.auto_match', executionClass: 'B' },
    { actionType: 'reminder.send', executionClass: 'B' },
    { actionType: 'email.send', executionClass: 'B' },
    { actionType: 'payment.execute', executionClass: 'C' },
    { actionType: 'tax.submit_return', executionClass: 'C' },
    { actionType: 'payroll.change', executionClass: 'C' },
    { actionType: 'payroll.approve', executionClass: 'C' },
    { actionType: 'period.close', executionClass: 'C' },
    { actionType: 'supplier.change_bank_details', executionClass: 'C' },
    { actionType: 'refund.execute_high_value', executionClass: 'C' },
    { actionType: 'document.delete_sensitive', executionClass: 'C' },
  ];
  await tx.approvalPolicy.createMany({
    data: policies.map((p) => ({
      businessId,
      actionType: p.actionType,
      executionClass: p.executionClass,
      autoApprove: false,
      isActive: true,
    })),
    skipDuplicates: true,
  });
}

export interface BusinessFoundationInput {
  organizationId: string;
  businessId: string;
  name: string;
  countryCode: string;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  createdById?: string | null;
  /** The date used to determine which fiscal years to open. Defaults to now. */
  asOf?: Date;
}

/**
 * Provision everything a new business needs to start bookkeeping:
 *  • default branch
 *  • chart of accounts
 *  • current and next fiscal year with 12 monthly periods each
 *  • default approval policies
 *  • document number sequences
 *
 * Must be called inside a transaction that has already created the Business row.
 */
export async function createBusinessFoundation(
  tx: Prisma.TransactionClient,
  input: BusinessFoundationInput,
) {
  const now = input.asOf ?? new Date();
  const startMonth = Math.min(Math.max(input.fiscalYearStartMonth, 1), 12);
  // Fiscal year that contains (or most recently started before) today.
  const startYear =
    now.getUTCMonth() + 1 >= startMonth ? now.getUTCFullYear() : now.getUTCFullYear() - 1;

  await tx.branch.create({
    data: {
      businessId: input.businessId,
      name: 'Head Office',
      code: 'HQ',
      isDefault: true,
    },
  });

  await tx.account.createMany({
    data: DEFAULT_CHART_OF_ACCOUNTS.map((account) => ({
      organizationId: input.organizationId,
      businessId: input.businessId,
      code: account.code,
      name: account.name,
      type: account.type,
      normalBalance: account.normalBalance,
      subtype: account.subtype ?? null,
      isSystem: account.isSystem ?? false,
    })),
  });

  for (let offset = 0; offset < 2; offset += 1) {
    const year = startYear + offset;
    const periods = monthPeriods(year, startMonth, 12);
    const startDate = periods[0]!.startDate;
    const endDate = periods[11]!.endDate;
    const fiscalYear = await tx.fiscalYear.create({
      data: {
        businessId: input.businessId,
        name: `FY ${year}/${String((year + 1) % 100).padStart(2, '0')}`,
        startDate,
        endDate,
        status: 'OPEN',
      },
    });
    await tx.accountingPeriod.createMany({
      data: periods.map((p) => ({
        businessId: input.businessId,
        fiscalYearId: fiscalYear.id,
        name: p.name,
        startDate: p.startDate,
        endDate: p.endDate,
        status: 'OPEN',
      })),
    });
  }

  await createDefaultApprovalPolicies(tx, input.businessId);

  const sequences = ['journal', 'invoice', 'credit_note', 'customer_payment', 'bill', 'debit_note', 'supplier_payment', 'expense', 'payroll_run', 'employee'];
  await tx.numberSequence.createMany({
    data: sequences.map((key) => ({ businessId: input.businessId, key, nextValue: 1 })),
  });

  return { startYear, startMonth };
}

/** Seed or refresh the system role definitions (organizationId = null). */
export async function ensureSystemRoles(
  db: Db,
  roles: Array<{ key: string; name: string; description: string; permissions: readonly string[] }>,
) {
  for (const role of roles) {
    const existing = await db.role.findFirst({
      where: { key: role.key, organizationId: null },
    });
    const data = {
      key: role.key,
      name: role.name,
      description: role.description,
      permissions: [...role.permissions],
      isSystem: true,
    };
    if (existing) {
      if (existing.isSystem) {
        await db.role.update({ where: { id: existing.id }, data });
      }
    } else {
      await db.role.create({ data: { ...data, organizationId: null } });
    }
  }
}

export interface PlanSeed {
  code: string;
  name: string;
  description: string;
  priceMonthly: string;
  priceYearly: string;
  currency: string;
  features: string[];
  limits: Record<string, number | null>;
  sortOrder: number;
}

export function planSeedsFromEnv(env: Record<string, string | undefined> = process.env): PlanSeed[] {
  const currency = env.PLAN_CURRENCY ?? 'USD';
  const price = (key: string) => {
    const raw = env[key];
    if (raw && /^\d+(\.\d{1,2})?$/.test(raw)) return raw;
    return '0';
  };
  return [
    {
      code: 'starter',
      name: 'Starter',
      description: 'For freelancers and small businesses getting their books in order.',
      priceMonthly: price('PLAN_STARTER_MONTHLY'),
      priceYearly: price('PLAN_STARTER_YEARLY'),
      currency,
      features: ['Up to 2 businesses', '3 team seats', 'Core bookkeeping', 'Invoices & expenses', 'Yvonne AI assistant (text)', 'Financial reports'],
      limits: { businesses: 2, seats: 3, aiMessagesPerMonth: 200, voiceMinutesPerMonth: 0, documentsPerMonth: 100 },
      sortOrder: 1,
    },
    {
      code: 'professional',
      name: 'Professional',
      description: 'For growing businesses that need automation and voice.',
      priceMonthly: price('PLAN_PROFESSIONAL_MONTHLY'),
      priceYearly: price('PLAN_PROFESSIONAL_YEARLY'),
      currency,
      features: ['Up to 5 businesses', '10 team seats', 'Approval workflows', 'Bank reconciliation', 'Yvonne AI + voice', 'Document intelligence', 'Payroll workflows'],
      limits: { businesses: 5, seats: 10, aiMessagesPerMonth: 1500, voiceMinutesPerMonth: 300, documentsPerMonth: 1000 },
      sortOrder: 2,
    },
    {
      code: 'business',
      name: 'Business',
      description: 'For medium-sized businesses with multiple branches and controls.',
      priceMonthly: price('PLAN_BUSINESS_MONTHLY'),
      priceYearly: price('PLAN_BUSINESS_YEARLY'),
      currency,
      features: ['Up to 15 businesses', '50 team seats', 'Advanced approvals & audit', 'Multi-currency', 'Email integrations', 'Priority support'],
      limits: { businesses: 15, seats: 50, aiMessagesPerMonth: 6000, voiceMinutesPerMonth: 1500, documentsPerMonth: 6000 },
      sortOrder: 3,
    },
    {
      code: 'enterprise',
      name: 'Enterprise',
      description: 'For large organizations with bespoke integration and security needs.',
      priceMonthly: price('PLAN_ENTERPRISE_MONTHLY'),
      priceYearly: price('PLAN_ENTERPRISE_YEARLY'),
      currency,
      features: ['Unlimited businesses', 'Custom seats', 'SSO & advanced security (roadmap)', 'Dedicated onboarding', 'Custom integrations', 'SLA'],
      limits: { businesses: null, seats: null, aiMessagesPerMonth: null, voiceMinutesPerMonth: null, documentsPerMonth: null },
      sortOrder: 4,
    },
    {
      code: 'accounting_partner',
      name: 'Accounting Partner',
      description: 'For accounting firms managing many client organizations.',
      priceMonthly: price('PLAN_ACCOUNTING_PARTNER_MONTHLY'),
      priceYearly: price('PLAN_ACCOUNTING_PARTNER_YEARLY'),
      currency,
      features: ['Client organization workspace', 'Bulk business management', 'Team roles per client', 'Consolidated reporting (roadmap)', 'Yvonne AI + voice'],
      limits: { businesses: 100, seats: 25, aiMessagesPerMonth: 10000, voiceMinutesPerMonth: 3000, documentsPerMonth: 10000 },
      sortOrder: 5,
    },
  ];
}

export async function ensureSubscriptionPlans(
  db: Db,
  env: Record<string, string | undefined> = process.env,
) {
  for (const plan of planSeedsFromEnv(env)) {
    await db.subscriptionPlan.upsert({
      where: { code: plan.code },
      update: {
        name: plan.name,
        description: plan.description,
        priceMonthly: plan.priceMonthly,
        priceYearly: plan.priceYearly,
        currency: plan.currency,
        features: plan.features,
        limits: plan.limits,
        sortOrder: plan.sortOrder,
        isActive: true,
      },
      create: {
        code: plan.code,
        name: plan.name,
        description: plan.description,
        priceMonthly: plan.priceMonthly,
        priceYearly: plan.priceYearly,
        currency: plan.currency,
        features: plan.features,
        limits: plan.limits,
        sortOrder: plan.sortOrder,
        isActive: true,
      },
    });
  }
}

// Re-export the system account codes for convenience in services.
export { SYSTEM_ACCOUNTS };
