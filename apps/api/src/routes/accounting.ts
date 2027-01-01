import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma, type JournalEntry } from '@yvonne/database';
import { evaluateActionPolicy, hasPermission } from '@yvonne/permissions';
import { Errors, dec, parseDateOnly } from '@yvonne/shared';
import {
  createAccountSchema,
  createBusinessSchema,
  createJournalSchema,
  dateOnlySchema,
  generalLedgerQuerySchema,
  idSchema,
  journalListQuerySchema,
  periodCloseSchema,
  postJournalSchema,
  reportQuerySchema,
  reverseJournalSchema,
  updateAccountSchema,
  updateBusinessSchema,
} from '@yvonne/validation';
import { createBusinessFoundation } from '@yvonne/database';
import { recordAudit } from '../lib/audit';
import { ok, pageMeta, parse, skipTake } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps, TenantContext } from '../types';
import { createApprovalRequest, loadPolicies } from '../services/approval-service';
import {
  closePeriod,
  createJournalEntry,
  postJournalEntry,
  reverseJournalEntry,
} from '../services/accounting';
import {
  balanceSheetReport,
  cashFlowReport,
  dashboardSummary,
  generalLedgerReport,
  payablesAging,
  profitAndLossReport,
  receivablesAging,
  resolveReportRange,
  trialBalanceReport,
} from '../services/reports';
import { requestMeta, requireOrgAccess } from './org-helpers';

const optionalDateRangeQuery = z
  .object({
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
    accountId: idSchema.optional(),
    asOf: dateOnlySchema.optional(),
    fiscalYearId: idSchema.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: '"from" must be on or before "to"', path: ['from'] });

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
}

/**
 * Submit a draft journal for posting under the current policy.
 * - journals:post permission is required.
 * - When the active `journal.post` policy auto-approves (and is within threshold) the entry posts now.
 * - Otherwise a class B approval request is created; a different human with permission must approve it.
 */
export async function submitJournalForPosting(
  deps: AppDeps,
  tenant: TenantContext,
  journal: JournalEntry & { lines?: unknown },
  reason?: string,
): Promise<
  | { posted: true; journal: JournalEntry }
  | { posted: false; journal: JournalEntry; approvalRequest: Awaited<ReturnType<typeof createApprovalRequest>> }
> {
  if (!hasPermission(tenant.grants, 'journals:post')) {
    throw Errors.forbidden('Posting a journal requires the "journals:post" permission', { requiredPermission: 'journals:post' });
  }
  if (journal.status === 'POSTED') return { posted: true, journal };
  if (journal.status !== 'DRAFT') {
    throw Errors.conflict(`Journal entry ${journal.entryNumber} is ${journal.status} and cannot be posted`, { code: 'INVALID_STATE' });
  }
  const policies = await loadPolicies(deps.prisma, tenant.businessId);
  const decision = evaluateActionPolicy('journal.post', {
    amount: journal.baseTotalDebit.toString(),
    policies: policies.filter((p) => p.actionType === 'journal.post'),
  });
  if (decision === 'AUTO') {
    const posted = await deps.prisma.$transaction(async (tx) => {
      const entry = await postJournalEntry(tx, tenant, journal.id);
      await recordAudit(tx, {
        ...requestMeta({} as Request),
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'journal.posted',
        entityType: 'JournalEntry',
        entityId: entry.id,
        before: { status: 'DRAFT' },
        after: { status: 'POSTED', entryNumber: entry.entryNumber, autoApprovedByPolicy: true },
      });
      return entry;
    });
    return { posted: true, journal: posted };
  }
  const approval = await deps.prisma.$transaction((tx) =>
    createApprovalRequest(tx, tenant, {
      actionType: 'journal.post',
      title: `Post journal ${journal.entryNumber}`,
      description: `Approval requested to post journal entry ${journal.entryNumber} (${journal.description}) for ${journal.baseTotalDebit.toString()} ${tenant.baseCurrency}. Posting affects the general ledger and reports; posted entries cannot be edited or deleted.`,
      reason: reason ?? null,
      amount: journal.baseTotalDebit.toString(),
      currency: tenant.baseCurrency,
      payload: { journalId: journal.id, reason: reason ?? null },
      requestedById: tenant.userId ?? tenant.actorId,
      requestedByType: tenant.actorType,
    }),
  );
  return { posted: false, journal, approvalRequest: approval };
}

export function createAccountingRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Businesses ─────────────────────────────────────────────────────────────

  router.get(
    '/businesses',
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const allBusiness = ['owner', 'administrator', 'business_owner'].includes(tenant.roleKey ?? '');
      const memberships = tenant.memberId
        ? await deps.prisma.organizationMember.findUnique({
            where: { id: tenant.memberId },
            include: { businessAccess: { select: { businessId: true } }, role: true },
          })
        : null;
      const accessibleIds = memberships?.businessAccess.map((b) => b.businessId) ?? [];
      const businesses = await deps.prisma.business.findMany({
        where: {
          organizationId: tenant.organizationId,
          ...(allBusiness ? {} : { id: { in: accessibleIds.length ? accessibleIds : ['__none__'] } }),
        },
        orderBy: { createdAt: 'asc' },
        include: { _count: { select: { accounts: true, journalEntries: true } } },
      });
      res.json({
        data: {
          businesses: businesses.map((b) => ({
            id: b.id,
            name: b.name,
            legalName: b.legalName,
            countryCode: b.countryCode,
            baseCurrency: b.baseCurrency,
            timezone: b.timezone,
            taxId: b.taxId,
            address: b.address,
            industry: b.industry,
            fiscalYearStartMonth: b.fiscalYearStartMonth,
            isActive: b.isActive,
            createdAt: b.createdAt,
            accountsCount: b._count.accounts,
            journalEntriesCount: b._count.journalEntries,
          })),
          activeBusinessId: tenant.businessId,
        },
      });
    }),
  );

  router.get(
    '/businesses/current',
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const [branches, fiscalYears, subscription] = await Promise.all([
        deps.prisma.branch.findMany({ where: { businessId: tenant.businessId }, orderBy: { createdAt: 'asc' } }),
        deps.prisma.fiscalYear.findMany({
          where: { businessId: tenant.businessId },
          orderBy: { startDate: 'asc' },
          include: { periods: { orderBy: { startDate: 'asc' } } },
        }),
        deps.prisma.subscription.findUnique({ where: { organizationId: tenant.organizationId }, include: { plan: true } }),
      ]);
      res.json({
        data: {
          business: tenant.business,
          branches,
          fiscalYears,
          subscription: subscription
            ? { status: subscription.status, billingCycle: subscription.billingCycle, trialEndsAt: subscription.trialEndsAt, plan: subscription.plan }
            : null,
          today: tenant.today,
          roleKey: tenant.roleKey,
          permissions: tenant.grants,
        },
      });
    }),
  );

  router.post(
    '/businesses',
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createBusinessSchema, req.body);
      const orgCtx = await requireOrgAccess(deps, req, tenant.organizationId, 'business:create');
      const subscription = await deps.prisma.subscription.findUnique({
        where: { organizationId: orgCtx.organizationId },
        include: { plan: true },
      });
      const limits = (subscription?.plan.limits ?? null) as Record<string, unknown> | null;
      const businessLimit = limits && typeof limits.businesses === 'number' ? limits.businesses : null;
      if (businessLimit !== null) {
        const count = await deps.prisma.business.count({ where: { organizationId: orgCtx.organizationId, isActive: true } });
        if (count >= businessLimit) {
          throw Errors.forbidden(`Your ${subscription!.plan.name} plan allows up to ${businessLimit} active businesses. Upgrade to add more.`, {
            code: 'PLAN_LIMIT_REACHED',
            limit: businessLimit,
          });
        }
      }
      const created = await deps.prisma.$transaction(async (tx) => {
        const business = await tx.business.create({
          data: {
            organizationId: tenant.organizationId,
            name: input.name,
            legalName: input.legalName ?? null,
            countryCode: input.countryCode ?? tenant.countryCode,
            baseCurrency: input.baseCurrency ?? tenant.baseCurrency,
            timezone: input.timezone ?? tenant.timezone,
            taxId: input.taxId ?? null,
            address: input.address ?? null,
            industry: input.industry ?? null,
            fiscalYearStartMonth: input.fiscalYearStartMonth,
            createdById: tenant.userId ?? null,
          },
        });
        await createBusinessFoundation(tx, {
          organizationId: tenant.organizationId,
          businessId: business.id,
          name: business.name,
          countryCode: business.countryCode,
          baseCurrency: business.baseCurrency,
          fiscalYearStartMonth: business.fiscalYearStartMonth,
          createdById: tenant.userId ?? null,
        });
        if (tenant.memberId) {
          await tx.businessAccess.upsert({
            where: { memberId_businessId: { memberId: tenant.memberId, businessId: business.id } },
            update: {},
            create: { memberId: tenant.memberId, businessId: business.id },
          });
        }
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: business.id,
          actorType: orgCtx.actorType,
          actorId: orgCtx.actorId,
          action: 'business.created',
          entityType: 'Business',
          entityId: business.id,
          after: { name: business.name, countryCode: business.countryCode, baseCurrency: business.baseCurrency },
        });
        return business;
      });
      res.status(201).json({ data: { business: created } });
    }),
  );

  router.patch(
    '/businesses/current',
    requirePermission('business:update'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(updateBusinessSchema, req.body);
      const updated = await deps.prisma.$transaction(async (tx) => {
        const before = await tx.business.findUniqueOrThrow({ where: { id: tenant.businessId } });
        const business = await tx.business.update({
          where: { id: tenant.businessId },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.legalName !== undefined ? { legalName: input.legalName } : {}),
            ...(input.countryCode !== undefined ? { countryCode: input.countryCode } : {}),
            ...(input.baseCurrency !== undefined ? { baseCurrency: input.baseCurrency } : {}),
            ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
            ...(input.taxId !== undefined ? { taxId: input.taxId } : {}),
            ...(input.address !== undefined ? { address: input.address } : {}),
            ...(input.industry !== undefined ? { industry: input.industry } : {}),
            ...(input.fiscalYearStartMonth !== undefined ? { fiscalYearStartMonth: input.fiscalYearStartMonth } : {}),
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'business.updated',
          entityType: 'Business',
          entityId: tenant.businessId,
          before: { name: before.name, baseCurrency: before.baseCurrency, countryCode: before.countryCode, timezone: before.timezone },
          after: input,
        });
        return business;
      });
      res.json({ data: { business: updated } });
    }),
  );

  // ── Chart of accounts ──────────────────────────────────────────────────────

  router.get(
    '/accounts',
    requirePermission('accounts:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = z
        .object({
          type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']).optional(),
          active: z.enum(['true', 'false']).optional(),
          search: z.string().trim().max(120).optional(),
        })
        .parse(req.query);
      const accounts = await deps.prisma.account.findMany({
        where: {
          businessId: tenant.businessId,
          ...(query.type ? { type: query.type } : {}),
          ...(query.active ? { isActive: query.active === 'true' } : {}),
          ...(query.search
            ? {
                OR: [
                  { name: { contains: query.search, mode: 'insensitive' } },
                  { code: { contains: query.search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: { code: 'asc' },
      });
      res.json({ data: { accounts } });
    }),
  );

  router.post(
    '/accounts',
    requirePermission('accounts:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createAccountSchema, req.body);
      const duplicate = await deps.prisma.account.findFirst({ where: { businessId: tenant.businessId, code: input.code } });
      if (duplicate) throw Errors.conflict(`Account code ${input.code} already exists in this business`, { code: 'DUPLICATE_ACCOUNT_CODE' });
      const normalBalance = input.normalBalance ?? (input.type === 'ASSET' || input.type === 'EXPENSE' ? 'DEBIT' : 'CREDIT');
      const account = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.account.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            code: input.code,
            name: input.name,
            type: input.type,
            normalBalance,
            subtype: input.subtype ?? null,
            description: input.description ?? null,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'account.created',
          entityType: 'Account',
          entityId: created.id,
          after: { code: created.code, name: created.name, type: created.type, normalBalance: created.normalBalance },
        });
        return created;
      });
      res.status(201).json({ data: { account } });
    }),
  );

  router.patch(
    '/accounts/:accountId',
    requirePermission('accounts:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const accountId = idSchema.parse(req.params.accountId);
      const input = parse(updateAccountSchema, req.body);
      const existing = await deps.prisma.account.findFirst({ where: { id: accountId, businessId: tenant.businessId } });
      if (!existing) throw Errors.notFound('Account');
      if (existing.isSystem && input.isActive === false) {
        throw Errors.unprocessable('System accounts are used by automated postings and cannot be deactivated', 'SYSTEM_ACCOUNT_PROTECTED');
      }
      const account = await deps.prisma.$transaction(async (tx) => {
        const updated = await tx.account.update({ where: { id: existing.id }, data: input });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'account.updated',
          entityType: 'Account',
          entityId: existing.id,
          before: { name: existing.name, subtype: existing.subtype, description: existing.description, isActive: existing.isActive },
          after: input,
        });
        return updated;
      });
      res.json({ data: { account } });
    }),
  );

  // ── Fiscal years & periods ─────────────────────────────────────────────────

  router.get(
    '/periods',
    requirePermission('periods:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = z.object({ fiscalYearId: idSchema.optional(), status: z.enum(['OPEN', 'CLOSED']).optional() }).parse(req.query);
      const periods = await deps.prisma.accountingPeriod.findMany({
        where: {
          businessId: tenant.businessId,
          ...(query.fiscalYearId ? { fiscalYearId: query.fiscalYearId } : {}),
          ...(query.status ? { status: query.status } : {}),
        },
        include: {
          fiscalYear: { select: { id: true, name: true, status: true, startDate: true, endDate: true } },
          _count: { select: { journalEntries: true } },
        },
        orderBy: { startDate: 'asc' },
      });
      res.json({
        data: {
          periods: periods.map((p) => ({
            id: p.id,
            name: p.name,
            startDate: p.startDate,
            endDate: p.endDate,
            status: p.status,
            closedAt: p.closedAt,
            fiscalYearId: p.fiscalYearId,
            fiscalYear: p.fiscalYear,
            journalEntriesCount: p._count.journalEntries,
          })),
        },
      });
    }),
  );

  async function requestPeriodClose(req: Request, res: Response, periodId: string, note?: string) {
    const tenant = getTenant(req);
    if (!hasPermission(tenant.grants, 'periods:close')) {
      throw Errors.forbidden('Requesting a period close requires the "periods:close" permission', { requiredPermission: 'periods:close' });
    }
    const period = await deps.prisma.accountingPeriod.findFirst({ where: { id: periodId, businessId: tenant.businessId } });
    if (!period) throw Errors.notFound('Accounting period');
    if (period.status === 'CLOSED') throw Errors.conflict(`Period ${period.name} is already closed`, { code: 'INVALID_STATE' });
    const draftCount = await deps.prisma.journalEntry.count({ where: { businessId: tenant.businessId, periodId: period.id, status: 'DRAFT' } });
    const approval = await deps.prisma.$transaction((tx) =>
      createApprovalRequest(tx, tenant, {
        actionType: 'period.close',
        title: `Close accounting period ${period.name}`,
        description: `Approval requested to close ${period.name} (${period.startDate.toISOString().slice(0, 10)} to ${period.endDate.toISOString().slice(0, 10)}). Closing prevents any further postings in the period.${draftCount > 0 ? ` Warning: ${draftCount} draft journal(s) remain and must be resolved before closing will succeed.` : ''}`,
        reason: note ?? null,
        payload: { periodId: period.id, note: note ?? null },
        requestedById: tenant.userId ?? tenant.actorId,
        requestedByType: tenant.actorType,
        evidence: { periodName: period.name, draftCount },
      }),
    );
    res.status(202).json({
      data: {
        status: 'PENDING_APPROVAL',
        approvalRequest: approval,
        note: 'Period close is a class C action. A different human with the periods:close and approvals:decide permissions must approve it.',
      },
    });
  }
  router.post(
    '/periods/:periodId/close',
    asyncHandler(async (req, res) => {
      const input = parse(periodCloseSchema.partial(), req.body ?? {});
      return requestPeriodClose(req, res, idSchema.parse(req.params.periodId), input.note);
    }),
  );
  router.post(
    '/periods/close-request',
    asyncHandler(async (req, res) => {
      const input = parse(periodCloseSchema, req.body);
      return requestPeriodClose(req, res, input.periodId, input.note);
    }),
  );

  router.post(
    '/periods/:periodId/reopen',
    requirePermission('periods:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const periodId = idSchema.parse(req.params.periodId);
      const period = await deps.prisma.accountingPeriod.findFirst({ where: { id: periodId, businessId: tenant.businessId } });
      if (!period) throw Errors.notFound('Accounting period');
      if (period.status === 'OPEN') throw Errors.conflict('Period is already open', { code: 'INVALID_STATE' });
      const updated = await deps.prisma.$transaction(async (tx) => {
        const reopened = await tx.accountingPeriod.update({ where: { id: period.id }, data: { status: 'OPEN', closedAt: null, closedById: null } });
        await tx.fiscalYear.update({ where: { id: period.fiscalYearId }, data: { status: 'OPEN' } });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'period.reopened',
          entityType: 'AccountingPeriod',
          entityId: period.id,
          before: { status: 'CLOSED' },
          after: { status: 'OPEN' },
        });
        return reopened;
      });
      res.json({ data: { period: updated } });
    }),
  );

  // ── Journals ───────────────────────────────────────────────────────────────

  router.get(
    '/journals',
    requirePermission('journals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(journalListQuerySchema, req.query);
      const where: Prisma.JournalEntryWhereInput = {
        businessId: tenant.businessId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.source ? { source: query.source } : {}),
        ...(query.from || query.to
          ? {
              date: {
                ...(query.from ? { gte: parseDateOnly(query.from) } : {}),
                ...(query.to ? { lte: parseDateOnly(query.to) } : {}),
              },
            }
          : {}),
        ...(query.search
          ? {
              OR: [
                { description: { contains: query.search, mode: 'insensitive' } },
                { reference: { contains: query.search, mode: 'insensitive' } },
                { entryNumber: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };
      const [total, entries] = await Promise.all([
        deps.prisma.journalEntry.count({ where }),
        deps.prisma.journalEntry.findMany({
          where,
          include: { period: { select: { id: true, name: true } }, _count: { select: { lines: true } } },
          orderBy: [{ date: query.order }, { entryNumber: query.order }],
          ...skipTake(query.page, query.pageSize),
        }),
      ]);
      res.json({
        data: {
          journals: entries.map((e) => ({ ...e, lineCount: e._count.lines, _count: undefined, period: e.period })),
        },
        meta: pageMeta(total, query.page, query.pageSize),
      });
    }),
  );

  router.get(
    '/journals/:journalId',
    requirePermission('journals:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const journalId = idSchema.parse(req.params.journalId);
      const entry = await deps.prisma.journalEntry.findFirst({
        where: { id: journalId, businessId: tenant.businessId },
        include: {
          period: { select: { id: true, name: true, status: true } },
          branch: { select: { id: true, name: true, code: true } },
          lines: { include: { account: { select: { id: true, code: true, name: true, type: true } } }, orderBy: { id: 'asc' } },
          reverses: { select: { id: true, entryNumber: true, date: true } },
          reversedBy: { select: { id: true, entryNumber: true, date: true, status: true } },
        },
      });
      if (!entry) throw Errors.notFound('Journal entry');
      res.json({ data: { journal: entry } });
    }),
  );

  router.post(
    '/journals',
    requirePermission('journals:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createJournalSchema, req.body);
      if (input.post) {
        if (!hasPermission(tenant.grants, 'journals:post')) {
          throw Errors.forbidden('Posting a journal requires the "journals:post" permission', { requiredPermission: 'journals:post' });
        }
      }
      const exchangeRateMissing = input.currency !== undefined && input.currency !== tenant.baseCurrency && input.exchangeRate === '1';
      if (exchangeRateMissing) {
        throw Errors.unprocessable(
          `A foreign-currency journal in ${input.currency} needs an explicit exchangeRate to ${tenant.baseCurrency}`,
          'EXCHANGE_RATE_REQUIRED',
        );
      }
      const entry = await deps.prisma.$transaction(async (tx) => {
        const created = await createJournalEntry(tx, {
          tenant,
          date: input.date,
          description: input.description,
          reference: input.reference ?? null,
          currency: input.currency ?? tenant.baseCurrency,
          exchangeRate: input.exchangeRate,
          branchId: input.branchId ?? null,
          lines: input.lines.map((l) => ({
            accountId: l.accountId,
            description: l.description ?? null,
            debit: l.debit,
            credit: l.credit,
            customerId: l.customerId ?? null,
            supplierId: l.supplierId ?? null,
          })),
          source: 'MANUAL',
          posted: false,
          idempotencyKey: input.idempotencyKey ? `journal:${input.idempotencyKey}` : null,
          actorId: tenant.actorId,
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'journal.created',
          entityType: 'JournalEntry',
          entityId: created.id,
          after: {
            entryNumber: created.entryNumber,
            status: created.status,
            totalDebit: created.totalDebit.toString(),
            currency: created.currency,
            description: created.description,
          },
        });
        return created;
      });

      if (!input.post) {
        res.status(201).json({ data: { journal: entry, status: entry.status } });
        return;
      }
      const outcome = await submitJournalForPosting(deps, tenant, entry, 'Submitted for posting on creation');
      res.status(201).json({
        data: {
          journal: outcome.journal,
          posted: outcome.posted,
          status: outcome.posted ? 'POSTED' : 'PENDING_APPROVAL',
          ...(outcome.posted ? {} : { approvalRequest: outcome.approvalRequest }),
          ...(outcome.posted ? {} : { note: 'The journal is saved as a DRAFT. A different user with journals:post must approve the posting request under the current policy.' }),
        },
      });
    }),
  );

  router.post(
    '/journals/:journalId/post',
    requirePermission('journals:post'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const journalId = idSchema.parse(req.params.journalId);
      const input = parse(postJournalSchema, req.body ?? {});
      const entry = await deps.prisma.journalEntry.findFirst({ where: { id: journalId, businessId: tenant.businessId } });
      if (!entry) throw Errors.notFound('Journal entry');
      const outcome = await submitJournalForPosting(deps, tenant, entry, input.idempotencyKey ? undefined : 'Requested via API');
      res.status(outcome.posted ? 200 : 202).json({
        data: {
          journal: outcome.journal,
          posted: outcome.posted,
          status: outcome.posted ? 'POSTED' : 'PENDING_APPROVAL',
          ...(outcome.posted ? {} : { approvalRequest: outcome.approvalRequest }),
        },
      });
    }),
  );

  router.post(
    '/journals/:journalId/reverse',
    requirePermission('journals:reverse'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const journalId = idSchema.parse(req.params.journalId);
      const input = parse(reverseJournalSchema, req.body);
      const result = await deps.prisma.$transaction(async (tx) => {
        const out = await reverseJournalEntry(tx, tenant, {
          journalId,
          date: input.date,
          reason: input.reason,
          idempotencyKey: input.idempotencyKey ? `reversal:${input.idempotencyKey}` : null,
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'journal.reversed',
          entityType: 'JournalEntry',
          entityId: out.original.id,
          before: { status: 'POSTED' },
          after: { status: 'REVERSED', reversedByEntryId: out.reversal.id, reversalEntryNumber: out.reversal.entryNumber, reason: input.reason },
        });
        return out;
      });
      res.status(201).json({
        data: {
          reversal: result.reversal,
          original: { id: result.original.id, entryNumber: result.original.entryNumber, status: result.original.status, reversedByEntryId: result.original.reversedByEntryId },
        },
      });
    }),
  );

  router.delete(
    '/journals/:journalId',
    requirePermission('journals:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const journalId = idSchema.parse(req.params.journalId);
      const entry = await deps.prisma.journalEntry.findFirst({ where: { id: journalId, businessId: tenant.businessId } });
      if (!entry) throw Errors.notFound('Journal entry');
      if (entry.status !== 'DRAFT') {
        throw Errors.conflict(
          `Journal ${entry.entryNumber} is ${entry.status}. Posted journals are immutable: use a reversal entry instead of deleting.`,
          { code: 'IMMUTABLE_JOURNAL' },
        );
      }
      await deps.prisma.$transaction(async (tx) => {
        await tx.journalEntry.delete({ where: { id: entry.id } });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'journal.draft_deleted',
          entityType: 'JournalEntry',
          entityId: entry.id,
          before: { entryNumber: entry.entryNumber, status: 'DRAFT', description: entry.description },
        });
      });
      res.json({ data: { ok: true } });
    }),
  );

  // ── Reports ────────────────────────────────────────────────────────────────

  router.get(
    '/reports/trial-balance',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(optionalDateRangeQuery, req.query);
      const report = await trialBalanceReport(deps.prisma, tenant, { from: query.from, to: query.to });
      if (query.format === 'csv') {
        const csv = toCsv(
          ['Code', 'Account', 'Type', 'Debit', 'Credit'],
          report.rows.map((r) => [r.code, r.name, r.type, r.debit.toFixed(2), r.credit.toFixed(2)]),
        );
        res.type('text/csv').send(csv);
        return;
      }
      res.json({ data: { currency: tenant.baseCurrency, from: query.from ?? null, to: query.to ?? null, basis: query.from ? 'period' : 'cumulative', ...report } });
    }),
  );

  router.get(
    '/reports/profit-and-loss',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(reportQuerySchema, req.query);
      const range = resolveReportRange(tenant, { from: query.from, to: query.to });
      const report = await profitAndLossReport(deps.prisma, tenant, range);
      if (query.format === 'csv') {
        const rows: unknown[][] = [];
        for (const [label, section] of [
          ['Revenue', report.revenue],
          ['Cost of sales', report.costOfSales],
          ['Operating expenses', report.operatingExpenses],
          ['Other income', report.otherIncome],
        ] as const) {
          for (const line of section.lines) rows.push([label, line.code, line.name, line.amount.toFixed(2)]);
        }
        rows.push(['Summary', '', 'Gross profit', report.grossProfit.toFixed(2)]);
        rows.push(['Summary', '', 'Operating profit', report.operatingProfit.toFixed(2)]);
        rows.push(['Summary', '', 'Net profit', report.netProfit.toFixed(2)]);
        res.type('text/csv').send(toCsv(['Section', 'Code', 'Account', 'Amount'], rows));
        return;
      }
      const comparative = query.comparative ? await profitAndLossReport(deps.prisma, tenant, previousPeriod(tenant, range)) : undefined;
      res.json({ data: { currency: tenant.baseCurrency, ...report, ...(comparative ? { comparative: { range: previousPeriod(tenant, range), ...comparative } } : {}) } });
    }),
  );

  router.get(
    '/reports/balance-sheet',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(optionalDateRangeQuery, req.query);
      const asOf = query.asOf ?? tenant.today;
      const report = await balanceSheetReport(deps.prisma, tenant, asOf);
      res.json({ data: { currency: tenant.baseCurrency, ...report } });
    }),
  );

  router.get(
    '/reports/cash-flow',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(reportQuerySchema, req.query);
      const range = resolveReportRange(tenant, { from: query.from, to: query.to });
      const report = await cashFlowReport(deps.prisma, tenant, range);
      res.json({ data: { currency: tenant.baseCurrency, ...report } });
    }),
  );

  router.get(
    '/reports/general-ledger',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(generalLedgerQuerySchema, req.query);
      const report = await generalLedgerReport(deps.prisma, tenant, query);
      res.json({ data: { currency: tenant.baseCurrency, ...report } });
    }),
  );

  router.get(
    '/reports/aging/receivables',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(optionalDateRangeQuery, req.query);
      const report = await receivablesAging(deps.prisma, tenant, query.asOf);
      res.json({ data: { currency: tenant.baseCurrency, ...report } });
    }),
  );

  router.get(
    '/reports/aging/payables',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(optionalDateRangeQuery, req.query);
      const report = await payablesAging(deps.prisma, tenant, query.asOf);
      res.json({ data: { currency: tenant.baseCurrency, ...report } });
    }),
  );

  router.get(
    '/reports/dashboard',
    requirePermission('reports:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const summary = await dashboardSummary(deps.prisma, tenant);
      res.json({ data: summary });
    }),
  );

  return router;
}

function previousPeriod(tenant: TenantContext, range: { from: string; to: string }): { from: string; to: string } {
  const from = parseDateOnly(range.from);
  const to = parseDateOnly(range.to);
  const spanDays = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1);
  const prevTo = new Date(from.getTime() - 86_400_000);
  const prevFrom = new Date(prevTo.getTime() - (spanDays - 1) * 86_400_000);
  return { from: prevFrom.toISOString().slice(0, 10), to: prevTo.toISOString().slice(0, 10) };
}

export { dec };
