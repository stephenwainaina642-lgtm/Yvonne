import { Prisma, type Account, type AccountingPeriod, type JournalEntry, type JournalLine } from '@yvonne/database';
import {
  Decimal,
  Errors,
  dec,
  formatDateOnly,
  parseDateOnly,
  roundLedger,
  type DecimalInput,
} from '@yvonne/shared';
import {
  buildReversalLines,
  validateJournal,
  type LedgerAccount,
  type PostedEntry,
  type TaggedLedgerLine,
} from '@yvonne/accounting-engine';
import type { TenantContext } from '../types';
import { nextDocumentNumber } from './numbering';

type Tx = Prisma.TransactionClient;
type Db = Tx | { journalEntry: Tx['journalEntry']; account: Tx['account']; accountingPeriod: Tx['accountingPeriod']; journalLine: Tx['journalLine']; fiscalYear: Tx['fiscalYear'] };

export type JournalWithLines = JournalEntry & { lines: JournalLine[] };

export function toLedgerAccount(account: Account): LedgerAccount {
  return {
    id: account.id,
    code: account.code,
    name: account.name,
    type: account.type,
    normalBalance: account.normalBalance,
    subtype: account.subtype,
  };
}

export async function loadAccounts(db: Pick<Tx, 'account'>, businessId: string): Promise<Account[]> {
  return db.account.findMany({ where: { businessId }, orderBy: { code: 'asc' } });
}

export async function findSystemAccount(db: Pick<Tx, 'account'>, businessId: string, code: string): Promise<Account> {
  const account = await db.account.findFirst({ where: { businessId, code } });
  if (!account) {
    throw Errors.unprocessable(`System account ${code} is missing from this business chart of accounts`, 'ACCOUNT_NOT_FOUND');
  }
  if (!account.isActive) {
    throw Errors.unprocessable(`System account ${account.code} (${account.name}) is inactive`, 'ACCOUNT_INACTIVE');
  }
  return account;
}

/** Find the accounting period covering `date`; it must exist and be OPEN for any posting. */
export async function resolveOpenPeriod(
  db: Pick<Tx, 'accountingPeriod'>,
  businessId: string,
  date: Date,
): Promise<AccountingPeriod> {
  const period = await db.accountingPeriod.findFirst({
    where: { businessId, startDate: { lte: date }, endDate: { gte: date } },
  });
  if (!period) {
    throw Errors.unprocessable(
      `No accounting period covers ${formatDateOnly(date)}. Open or create a period for this date first.`,
      'PERIOD_NOT_FOUND',
    );
  }
  if (period.status === 'CLOSED') {
    throw Errors.unprocessable(
      `Accounting period ${period.name} is closed. Use a date in an open period or reverse in an open period.`,
      'PERIOD_CLOSED',
    );
  }
  return period;
}

export interface JournalLineRequest {
  accountId: string;
  description?: string | null;
  debit?: DecimalInput;
  credit?: DecimalInput;
  customerId?: string | null;
  supplierId?: string | null;
  employeeId?: string | null;
}

export interface CreateJournalOptions {
  tenant: TenantContext;
  date: string;
  description: string;
  reference?: string | null;
  currency?: string;
  exchangeRate?: DecimalInput;
  branchId?: string | null;
  lines: JournalLineRequest[];
  source?: Prisma.JournalEntryCreateInput['source'];
  sourceType?: string | null;
  sourceId?: string | null;
  /** Create the entry directly in POSTED state (only for system-generated documents). */
  posted?: boolean;
  idempotencyKey?: string | null;
  actorId?: string | null;
}

function trimMoney(value: Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value.toFixed(4));
}

/**
 * Validate and persist a journal entry inside the caller's transaction.
 * Supports idempotency via (businessId, idempotencyKey). Posted entries are never mutated afterwards.
 */
export async function createJournalEntry(tx: Tx, options: CreateJournalOptions): Promise<JournalWithLines> {
  const { tenant } = options;
  const businessId = tenant.businessId;
  if (options.idempotencyKey) {
    const existing = await tx.journalEntry.findFirst({
      where: { businessId, idempotencyKey: options.idempotencyKey },
      include: { lines: true },
    });
    if (existing) return existing;
  }

  const accounts = await loadAccounts(tx, businessId);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  for (const line of options.lines) {
    const account = accountById.get(line.accountId);
    if (account && !account.isActive) {
      throw Errors.unprocessable(`Account ${account.code} (${account.name}) is inactive`, 'ACCOUNT_INACTIVE');
    }
  }

  const exchangeRate = dec(options.exchangeRate ?? 1);
  const validation = validateJournal({
    accounts: accounts.map(toLedgerAccount),
    lines: options.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description ?? undefined,
      debit: l.debit ?? 0,
      credit: l.credit ?? 0,
    })),
    exchangeRate,
  });
  if (!validation.ok) {
    const first = validation.errors[0]!;
    throw Errors.unprocessable(first.message, first.code, { errors: validation.errors });
  }

  const date = parseDateOnly(options.date);
  const period = await resolveOpenPeriod(tx, businessId, date);

  let branchId: string | null = options.branchId ?? null;
  if (branchId) {
    const branch = await tx.branch.findFirst({ where: { id: branchId, businessId } });
    if (!branch) throw Errors.notFound('Branch');
  } else {
    const defaultBranch = await tx.branch.findFirst({ where: { businessId, isDefault: true } });
    branchId = defaultBranch?.id ?? null;
  }

  if (options.posted && options.idempotencyKey) {
    // handled above; re-check avoided duplicate race below
  }

  const entryNumber = await nextDocumentNumber(tx, businessId, 'journal');
  const currency = (options.currency ?? tenant.baseCurrency).toUpperCase();
  const posted = options.posted === true;
  const now = new Date();

  try {
    const created = await tx.journalEntry.create({
      data: {
        organizationId: tenant.organizationId,
        businessId,
        branchId,
        entryNumber,
        date,
        periodId: period.id,
        description: options.description,
        reference: options.reference ?? null,
        source: options.source ?? 'MANUAL',
        sourceType: options.sourceType ?? null,
        sourceId: options.sourceId ?? null,
        status: posted ? 'POSTED' : 'DRAFT',
        currency,
        exchangeRate: new Prisma.Decimal(exchangeRate.toString()),
        totalDebit: trimMoney(validation.totalDebit),
        totalCredit: trimMoney(validation.totalCredit),
        baseTotalDebit: trimMoney(validation.baseTotalDebit),
        baseTotalCredit: trimMoney(validation.baseTotalCredit),
        postedAt: posted ? now : null,
        postedById: posted ? (options.actorId ?? tenant.actorId) : null,
        idempotencyKey: options.idempotencyKey ?? null,
        lines: {
          create: validation.lines.map((line, i) => {
            const request = options.lines[i]!;
            return {
              businessId,
              accountId: line.accountId,
              description: line.description ?? null,
              debit: trimMoney(line.debit),
              credit: trimMoney(line.credit),
              baseDebit: trimMoney(line.baseDebit),
              baseCredit: trimMoney(line.baseCredit),
              currency,
              customerId: request.customerId ?? null,
              supplierId: request.supplierId ?? null,
              employeeId: request.employeeId ?? null,
            };
          }),
        },
      },
      include: { lines: true },
    });
    return created;
  } catch (error) {
    if (options.idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const existing = await tx.journalEntry.findFirst({
        where: { businessId, idempotencyKey: options.idempotencyKey },
        include: { lines: true },
      });
      if (existing) return existing;
    }
    throw error;
  }
}

/** Post a DRAFT journal. Posting an already-posted journal is idempotent. */
export async function postJournalEntry(tx: Tx, tenant: TenantContext, journalId: string): Promise<JournalWithLines> {
  const entry = await tx.journalEntry.findFirst({
    where: { id: journalId, businessId: tenant.businessId },
    include: { lines: true },
  });
  if (!entry) throw Errors.notFound('Journal entry');
  if (entry.status === 'POSTED') return entry;
  if (entry.status !== 'DRAFT') {
    throw Errors.conflict(`Journal entry ${entry.entryNumber} is ${entry.status} and cannot be posted`, {
      code: 'INVALID_STATE',
      status: entry.status,
    });
  }

  const accounts = await loadAccounts(tx, tenant.businessId);
  const validation = validateJournal({
    accounts: accounts.map(toLedgerAccount),
    lines: entry.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description ?? undefined,
      debit: l.debit.toString(),
      credit: l.credit.toString(),
    })),
    exchangeRate: entry.exchangeRate.toString(),
  });
  if (!validation.ok) {
    const first = validation.errors[0]!;
    throw Errors.unprocessable(first.message, first.code, { errors: validation.errors });
  }

  await resolveOpenPeriod(tx, tenant.businessId, entry.date);
  const updated = await tx.journalEntry.update({
    where: { id: entry.id },
    data: { status: 'POSTED', postedAt: new Date(), postedById: tenant.actorId },
    include: { lines: true },
  });
  return updated;
}

export interface ReverseJournalInput {
  journalId: string;
  date: string;
  reason: string;
  idempotencyKey?: string | null;
}

/**
 * Reverse a POSTED journal by creating an equal-and-opposite POSTED entry in an open period.
 * The original entry is preserved (status REVERSED, linked to its reversal). Never deletes or edits lines.
 */
export async function reverseJournalEntry(
  tx: Tx,
  tenant: TenantContext,
  input: ReverseJournalInput,
): Promise<{ reversal: JournalWithLines; original: JournalWithLines }> {
  const businessId = tenant.businessId;
  if (input.idempotencyKey) {
    const existing = await tx.journalEntry.findFirst({
      where: { businessId, idempotencyKey: input.idempotencyKey },
      include: { lines: true },
    });
    if (existing && existing.reversesEntryId) {
      const original = await tx.journalEntry.findUniqueOrThrow({
        where: { id: existing.reversesEntryId },
        include: { lines: true },
      });
      return { reversal: existing, original };
    }
  }

  const original = await tx.journalEntry.findFirst({
    where: { id: input.journalId, businessId },
    include: { lines: true },
  });
  if (!original) throw Errors.notFound('Journal entry');
  if (original.status === 'DRAFT') {
    throw Errors.conflict('A draft journal cannot be reversed; post it first or delete the draft.', {
      code: 'INVALID_REVERSAL',
    });
  }
  if (original.status === 'REVERSED' || original.reversedByEntryId) {
    throw Errors.conflict(`Journal entry ${original.entryNumber} has already been reversed`, {
      code: 'ALREADY_REVERSED',
    });
  }
  if (original.status !== 'POSTED') {
    throw Errors.conflict(`Journal entry ${original.entryNumber} is ${original.status} and cannot be reversed`, {
      code: 'INVALID_REVERSAL',
    });
  }

  const date = parseDateOnly(input.date);
  const period = await resolveOpenPeriod(tx, businessId, date);

  const accounts = await loadAccounts(tx, businessId);
  const reversalLines = buildReversalLines(
    original.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description,
      debit: l.debit.toString(),
      credit: l.credit.toString(),
    })),
  );
  const validation = validateJournal({
    accounts: accounts.map(toLedgerAccount),
    lines: reversalLines,
    exchangeRate: original.exchangeRate.toString(),
  });
  if (!validation.ok) {
    const first = validation.errors[0]!;
    throw Errors.unprocessable(`Reversal failed validation: ${first.message}`, first.code);
  }

  const entryNumber = await nextDocumentNumber(tx, businessId, 'journal');
  const now = new Date();
  const reversal = await tx.journalEntry.create({
    data: {
      organizationId: tenant.organizationId,
      businessId,
      branchId: original.branchId,
      entryNumber,
      date,
      periodId: period.id,
      description: `Reversal of ${original.entryNumber}: ${input.reason}`.slice(0, 500),
      reference: original.reference,
      source: 'REVERSAL',
      sourceType: 'JournalEntry',
      sourceId: original.id,
      status: 'POSTED',
      currency: original.currency,
      exchangeRate: original.exchangeRate,
      totalDebit: original.totalCredit,
      totalCredit: original.totalDebit,
      baseTotalDebit: original.baseTotalCredit,
      baseTotalCredit: original.baseTotalDebit,
      postedAt: now,
      postedById: tenant.actorId,
      reversesEntryId: original.id,
      idempotencyKey: input.idempotencyKey ?? null,
      lines: {
        create: original.lines.map((line, i) => {
          const mirrored = validation.lines[i]!;
          return {
            businessId,
            accountId: line.accountId,
            description: line.description ? `Reversal: ${line.description}` : `Reversal of ${original.entryNumber}`,
            debit: trimMoney(mirrored.debit),
            credit: trimMoney(mirrored.credit),
            // Base amounts mirror the original exactly, preserving its FX allocation.
            baseDebit: new Prisma.Decimal(line.baseCredit.toFixed(4)),
            baseCredit: new Prisma.Decimal(line.baseDebit.toFixed(4)),
            currency: line.currency,
            customerId: line.customerId,
            supplierId: line.supplierId,
            employeeId: line.employeeId,
          };
        }),
      },
    },
    include: { lines: true },
  });

  const updatedOriginal = await tx.journalEntry.update({
    where: { id: original.id },
    data: { status: 'REVERSED', reversedByEntryId: reversal.id },
    include: { lines: true },
  });

  return { reversal, original: updatedOriginal };
}

/** Close an OPEN period. Refuses close while DRAFT journals exist in the period. Idempotent when already closed. */
export async function closePeriod(
  tx: Tx,
  tenant: TenantContext,
  periodId: string,
): Promise<AccountingPeriod> {
  const period = await tx.accountingPeriod.findFirst({ where: { id: periodId, businessId: tenant.businessId } });
  if (!period) throw Errors.notFound('Accounting period');
  if (period.status === 'CLOSED') return period;

  const draftCount = await tx.journalEntry.count({
    where: { businessId: tenant.businessId, periodId: period.id, status: 'DRAFT' },
  });
  if (draftCount > 0) {
    throw Errors.unprocessable(
      `Cannot close ${period.name}: ${draftCount} draft journal ${draftCount === 1 ? 'entry is' : 'entries are'} still unposted. Post or delete them first.`,
      'PERIOD_HAS_DRAFTS',
      { draftCount },
    );
  }
  const closed = await tx.accountingPeriod.update({
    where: { id: period.id },
    data: { status: 'CLOSED', closedAt: new Date(), closedById: tenant.actorId },
  });
  const openSiblings = await tx.accountingPeriod.count({
    where: { businessId: tenant.businessId, fiscalYearId: period.fiscalYearId, status: 'OPEN' },
  });
  if (openSiblings === 0) {
    await tx.fiscalYear.update({ where: { id: period.fiscalYearId }, data: { status: 'CLOSED' } });
  }
  return closed;
}

/** Convert persisted journal entries to the accounting-engine ledger shape. */
export function toPostedEntries(entries: JournalWithLines[]): PostedEntry[] {
  return entries.map((entry) => ({
    id: entry.id,
    date: entry.date,
    description: entry.description,
    reference: entry.reference,
    currency: entry.currency,
    lines: entry.lines.map((line) => ({
      accountId: line.accountId,
      debit: line.debit.toString(),
      credit: line.credit.toString(),
      baseDebit: line.baseDebit.toString(),
      baseCredit: line.baseCredit.toString(),
      description: line.description,
    })),
  }));
}

const LEDGER_STATUSES: Prisma.JournalEntryWhereInput['status'] = { in: ['POSTED', 'REVERSED'] };

/**
 * Load posted ledger entries (including reversed originals and their posted reversals,
 * which net to zero) optionally bounded by date.
 */
export async function loadPostedEntries(
  db: Pick<Tx, 'journalEntry'>,
  businessId: string,
  options: { from?: Date; to?: Date; order?: 'asc' | 'desc' } = {},
): Promise<JournalWithLines[]> {
  return db.journalEntry.findMany({
    where: {
      businessId,
      status: LEDGER_STATUSES,
      ...(options.from || options.to
        ? {
            date: {
              ...(options.from ? { gte: options.from } : {}),
              ...(options.to ? { lte: options.to } : {}),
            },
          }
        : {}),
    },
    include: { lines: true },
    orderBy: [{ date: options.order ?? 'asc' }, { entryNumber: 'asc' }],
  });
}

export async function loadLedgerLines(
  db: Pick<Tx, 'journalEntry'>,
  businessId: string,
  options: { from?: Date; to?: Date } = {},
): Promise<TaggedLedgerLine[]> {
  const entries = await loadPostedEntries(db, businessId, options);
  return toPostedEntries(entries).flatMap((entry) =>
    entry.lines.map((line) => ({
      ...line,
      journalEntryId: entry.id,
      date: entry.date,
      description: line.description ?? entry.description,
    })),
  );
}

export { roundLedger };
