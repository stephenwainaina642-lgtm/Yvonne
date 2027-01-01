import { z } from 'zod';
import { Prisma } from '@yvonne/database';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from '@yvonne/agent-core';
import { Errors, dec, formatDateOnly, parseDateOnly, roundLedger } from '@yvonne/shared';
import { dateOnlySchema, idSchema } from '@yvonne/validation';
import type { AppDeps, TenantContext } from '../types';
import { createJournalEntry, postJournalEntry, closePeriod, loadAccounts } from './accounting';
import {
  balanceSheetReport,
  cashPositionReport,
  generalLedgerReport,
  loadLedgerAccounts,
  monthToDateRange,
  payablesAging,
  profitAndLossReport,
  receivablesAging,
  trialBalanceReport,
  resolveReportRange,
} from './reports';
import { postApprovedPayrollRun } from './payroll';
import { sendApprovedEmail } from './email-send';

function money(value: unknown): string {
  return dec(value as string | number | Prisma.Decimal).toFixed(2);
}

function fmtDate(value: Date | string | null | undefined): string {
  if (!value) return '-';
  return formatDateOnly(value instanceof Date ? value : parseDateOnly(String(value).slice(0, 10)));
}

function periodArgs(text?: string, today?: string): { from?: string; to?: string } {
  const t = text ?? today ?? new Date().toISOString().slice(0, 10);
  const m = /(\d{4}-\d{2}-\d{2})\s*(?:to|until|had until|mpaka|-)\s*(\d{4}-\d{2}-\d{2})/.exec(t);
  return m ? { from: m[1], to: m[2] } : {};
}

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const periodParams = {
  from: z.preprocess(emptyToUndefined, dateOnlySchema.optional()),
  to: z.preprocess(emptyToUndefined, dateOnlySchema.optional()),
};

/**
 * Build the agent tool registry bound to the server-resolved tenant.
 *
 * Every tool executes with tenant ids captured here — never with ids supplied
 * by the model or the client — so a prompt-injected argument can never reach
 * another business. Read tools are class A; mutations are gated by
 * `executeTool` using the acting user's real permission grants and the
 * business's approval policies.
 */
export function buildAgentTools(deps: AppDeps, tenant: TenantContext): AgentToolDefinition[] {
  const businessId = tenant.businessId;

  const tools: AgentToolDefinition[] = [
    {
      name: 'get_financial_summary',
      description:
        'Grounded financial overview for a date range: cash position, receivables/payables outstanding, revenue, expenses, net profit, overdue balances and pending approvals. Amounts are in the business base currency. Defaults to month to date.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object(periodParams),
      async execute(args: { from?: string; to?: string }): Promise<AgentToolResult> {
        const defaults = monthToDateRange(tenant.today);
        const from = args.from ?? defaults.from;
        const to = args.to ?? defaults.to;
        if (from > to) return { ok: false, code: 'VALIDATION_ERROR', error: '"from" must be on or before "to"' };
        const pnl = await profitAndLossReport(deps.prisma, tenant, { from, to });
        const cash = await cashPositionReport(deps.prisma, tenant, to);
        const ar = await receivablesAging(deps.prisma, tenant, to);
        const ap = await payablesAging(deps.prisma, tenant, to);
        const pendingApprovals = await deps.prisma.approvalRequest.count({ where: { businessId, status: 'PENDING' } });
        const overdueAr = ar.rows.filter((r) => r.daysOverdue > 0).reduce((acc, r) => acc.plus(r.outstanding), new Prisma.Decimal(0));
        const overdueAp = ap.rows.filter((r) => r.daysOverdue > 0).reduce((acc, r) => acc.plus(r.outstanding), new Prisma.Decimal(0));
        const expenses = roundLedger(pnl.costOfSales.total.plus(pnl.operatingExpenses.total));
        return {
          ok: true,
          data: {
            period: { from, to },
            currency: tenant.baseCurrency,
            cashPosition: cash.total,
            receivablesOutstanding: ar.totalOutstanding,
            receivablesOverdue: roundLedger(overdueAr),
            payablesOutstanding: ap.totalOutstanding,
            payablesOverdue: roundLedger(overdueAp),
            revenue: pnl.revenue.total,
            expenses,
            netProfit: pnl.netProfit,
            pendingApprovals,
            note: 'Figures are computed from posted journals for the period and outstanding invoices/bills as recorded. Not a forecast.',
          },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        return [
          `Financial summary ${d.period.from} to ${d.period.to} (${d.currency}):`,
          `- Cash & bank position: ${money(d.cashPosition)}`,
          `- Revenue: ${money(d.revenue)}; Expenses: ${money(d.expenses)}; Net profit: ${money(d.netProfit)}`,
          `- Outstanding receivables: ${money(d.receivablesOutstanding)} (overdue ${money(d.receivablesOverdue)})`,
          `- Outstanding payables: ${money(d.payablesOutstanding)} (overdue ${money(d.payablesOverdue)})`,
          `- Pending approvals: ${d.pendingApprovals}`,
        ].join('\n');
      },
    },
    {
      name: 'get_profit_and_loss',
      description: 'Income statement (profit and loss) for an explicit date range from posted journals. Defaults to month to date.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object(periodParams),
      async execute(args: { from?: string; to?: string }): Promise<AgentToolResult> {
        const defaults = monthToDateRange(tenant.today);
        const from = args.from ?? defaults.from;
        const to = args.to ?? defaults.to;
        if (from > to) return { ok: false, code: 'VALIDATION_ERROR', error: '"from" must be on or before "to"' };
        const report = await profitAndLossReport(deps.prisma, tenant, { from, to });
        return { ok: true, data: { currency: tenant.baseCurrency, ...report } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        const lines = [
          `Profit & loss ${d.from} to ${d.to} (${d.currency}):`,
          `Revenue: ${money(d.revenue.total)}`,
          `Cost of sales: ${money(d.costOfSales.total)}`,
          `Gross profit: ${money(d.grossProfit)}`,
          `Operating expenses: ${money(d.operatingExpenses.total)}`,
          `Operating profit: ${money(d.operatingProfit)}`,
          `Other income: ${money(d.otherIncome.total)}`,
          `Net profit: ${money(d.netProfit)}`,
        ];
        const top = [...d.operatingExpenses.lines].sort((a: any, b: any) => Number(b.amount) - Number(a.amount)).slice(0, 3);
        if (top.length) lines.push(`Largest expenses: ${top.map((l: any) => `${l.name} ${money(l.amount)}`).join('; ')}`);
        return lines.join('\n');
      },
    },
    {
      name: 'get_balance_sheet',
      description: 'Balance sheet (assets, liabilities, equity, current earnings) as of a date from posted journals.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object({ asOf: z.preprocess(emptyToUndefined, dateOnlySchema.optional()) }),
      async execute(args: { asOf?: string }): Promise<AgentToolResult> {
        const report = await balanceSheetReport(deps.prisma, tenant, args.asOf ?? tenant.today);
        return { ok: true, data: { currency: tenant.baseCurrency, ...report } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        return [
          `Balance sheet as of ${d.asOf} (${d.currency}):`,
          `- Total assets: ${money(d.assets.total)}`,
          `- Total liabilities: ${money(d.liabilities.total)}`,
          `- Total equity (incl. current earnings ${money(d.currentEarnings)}): ${money(d.equity.total)}`,
          `- Balanced: ${d.balanced ? 'yes' : 'NO — investigate posted journals'}`,
        ].join('\n');
      },
    },
    {
      name: 'get_cash_position',
      description: 'Current cash and bank account balances from posted journals.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object({ asOf: z.preprocess(emptyToUndefined, dateOnlySchema.optional()) }),
      async execute(args: { asOf?: string }): Promise<AgentToolResult> {
        const report = await cashPositionReport(deps.prisma, tenant, args.asOf);
        return { ok: true, data: report };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        const accounts = (d.accounts as any[]).map((a) => `${a.code} ${a.name}: ${money(a.balance)}`).join('; ');
        return `Cash & bank position as of ${d.asOf} (${d.currency}): ${money(d.total)}${accounts ? ` — ${accounts}` : ''}`;
      },
    },
    {
      name: 'get_outstanding_invoices',
      description: 'Unpaid and partially paid issued customer invoices with amounts outstanding and overdue status.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object({}),
      async execute(): Promise<AgentToolResult> {
        const invoices = await deps.prisma.invoice.findMany({
          where: { businessId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
          include: { customer: { select: { name: true } } },
          orderBy: { dueDate: 'asc' },
          take: 100,
        });
        const today = parseDateOnly(tenant.today).getTime();
        let totalOutstanding = new Prisma.Decimal(0);
        const rows = invoices
          .filter((inv) => dec(inv.total).gt(dec(inv.amountPaid)))
          .map((inv) => {
            const outstanding = roundLedger(dec(inv.total).minus(dec(inv.amountPaid)));
            const outstandingBase = roundLedger(outstanding.times(dec(inv.exchangeRate)));
            totalOutstanding = totalOutstanding.plus(outstandingBase);
            return {
              id: inv.id,
              invoiceNumber: inv.invoiceNumber,
              customer: inv.customer.name,
              issueDate: fmtDate(inv.issueDate),
              dueDate: fmtDate(inv.dueDate),
              currency: inv.currency,
              total: inv.total,
              amountPaid: inv.amountPaid,
              outstanding,
              outstandingBase,
              overdue: inv.dueDate.getTime() < today,
              status: inv.status,
            };
          });
        return { ok: true, data: { asOf: tenant.today, currency: tenant.baseCurrency, count: rows.length, totalOutstandingBase: roundLedger(totalOutstanding), invoices: rows } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        if (d.count === 0) return 'There are no outstanding customer invoices.';
        const rows = (d.invoices as any[]).slice(0, 8).map((i) => `- ${i.invoiceNumber} ${i.customer}: ${money(i.outstanding)} ${i.currency} due ${i.dueDate}${i.overdue ? ' (OVERDUE)' : ''}`);
        return [`Outstanding customer invoices: ${d.count}, total ${money(d.totalOutstandingBase)} ${d.currency}.`, ...rows, d.count > 8 ? `…and ${d.count - 8} more.` : ''].filter(Boolean).join('\n');
      },
    },
    {
      name: 'get_outstanding_bills',
      description: 'Unpaid and partially paid supplier bills with amounts outstanding and overdue status.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object({}),
      async execute(): Promise<AgentToolResult> {
        const bills = await deps.prisma.bill.findMany({
          where: { businessId, status: { in: ['ENTERED', 'PARTIALLY_PAID'] } },
          include: { supplier: { select: { name: true } } },
          orderBy: { dueDate: 'asc' },
          take: 100,
        });
        const today = parseDateOnly(tenant.today).getTime();
        let totalOutstanding = new Prisma.Decimal(0);
        const rows = bills
          .filter((bill) => dec(bill.total).gt(dec(bill.amountPaid)))
          .map((bill) => {
            const outstanding = roundLedger(dec(bill.total).minus(dec(bill.amountPaid)));
            const outstandingBase = roundLedger(outstanding.times(dec(bill.exchangeRate)));
            totalOutstanding = totalOutstanding.plus(outstandingBase);
            return {
              id: bill.id,
              billNumber: bill.billNumber,
              supplier: bill.supplier.name,
              issueDate: fmtDate(bill.issueDate),
              dueDate: fmtDate(bill.dueDate),
              currency: bill.currency,
              total: bill.total,
              amountPaid: bill.amountPaid,
              outstanding,
              outstandingBase,
              overdue: bill.dueDate.getTime() < today,
              status: bill.status,
            };
          });
        return { ok: true, data: { asOf: tenant.today, currency: tenant.baseCurrency, count: rows.length, totalOutstandingBase: roundLedger(totalOutstanding), bills: rows } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        if (d.count === 0) return 'There are no outstanding supplier bills.';
        const rows = (d.bills as any[]).slice(0, 8).map((b) => `- ${b.billNumber} ${b.supplier}: ${money(b.outstanding)} ${b.currency} due ${b.dueDate}${b.overdue ? ' (OVERDUE)' : ''}`);
        return [`Outstanding supplier bills: ${d.count}, total ${money(d.totalOutstandingBase)} ${d.currency}.`, ...rows, d.count > 8 ? `…and ${d.count - 8} more.` : ''].filter(Boolean).join('\n');
      },
    },
    {
      name: 'get_expense_breakdown',
      description: 'Expense totals grouped by account for a date range from posted journals. Defaults to month to date.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object(periodParams),
      async execute(args: { from?: string; to?: string }): Promise<AgentToolResult> {
        const defaults = monthToDateRange(tenant.today);
        const from = args.from ?? defaults.from;
        const to = args.to ?? defaults.to;
        if (from > to) return { ok: false, code: 'VALIDATION_ERROR', error: '"from" must be on or before "to"' };
        const pnl = await profitAndLossReport(deps.prisma, tenant, { from, to });
        const all = [...pnl.costOfSales.lines, ...pnl.operatingExpenses.lines]
          .map((l) => ({ accountId: l.accountId, code: l.code, name: l.name, amount: l.amount }))
          .sort((a, b) => dec(b.amount).comparedTo(dec(a.amount)));
        const total = roundLedger(all.reduce((acc, l) => acc.plus(dec(l.amount)), new Prisma.Decimal(0)));
        return { ok: true, data: { from, to, currency: tenant.baseCurrency, total, categories: all } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        if ((d.categories as any[]).length === 0) return `No expenses were recorded from ${d.from} to ${d.to}.`;
        const rows = (d.categories as any[]).slice(0, 8).map((c) => `- ${c.name} (${c.code}): ${money(c.amount)}`);
        return [`Expenses ${d.from} to ${d.to} (${d.currency}) total ${money(d.total)}:`, ...rows].join('\n');
      },
    },
    {
      name: 'get_trial_balance',
      description: 'Trial balance from posted journals. With both from and to it shows period activity; with only to it shows cumulative balances as of that date.',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object(periodParams),
      async execute(args: { from?: string; to?: string }): Promise<AgentToolResult> {
        if (args.from && args.to && args.from > args.to) return { ok: false, code: 'VALIDATION_ERROR', error: '"from" must be on or before "to"' };
        const report = await trialBalanceReport(deps.prisma, tenant, args);
        return { ok: true, data: { currency: tenant.baseCurrency, basis: args.from ? 'period' : 'cumulative', ...args, ...report } };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        const rows = (d.rows as any[]).filter((r) => dec(r.debit).gt(0) || dec(r.credit).gt(0)).slice(0, 12).map((r) => `- ${r.code} ${r.name}: Dr ${money(r.debit)} / Cr ${money(r.credit)}`);
        return [`Trial balance (${d.basis}${d.to ? `, to ${d.to}` : ''}) ${d.currency}: total debits ${money(d.totalDebit)}, credits ${money(d.totalCredit)} — ${d.balanced ? 'balanced' : 'NOT BALANCED'}.`, ...rows].join('\n');
      },
    },
    {
      name: 'get_approval_status',
      description: 'Check pending approval requests or the status of a specific approval request by id.',
      executionClass: 'A',
      permission: 'approvals:read',
      parameters: z.object({ approvalId: z.preprocess(emptyToUndefined, idSchema.optional()) }),
      async execute(args: { approvalId?: string }): Promise<AgentToolResult> {
        if (args.approvalId) {
          const request = await deps.prisma.approvalRequest.findFirst({
            where: { id: args.approvalId, businessId },
            include: { actions: { orderBy: { createdAt: 'asc' } } },
          });
          if (!request) return { ok: false, code: 'NOT_FOUND', error: `Approval request ${args.approvalId} was not found in this business.` };
          return {
            ok: true,
            data: {
              approval: {
                id: request.id,
                actionType: request.actionType,
                title: request.title,
                description: request.description,
                executionClass: request.executionClass,
                status: request.status,
                amount: request.amount,
                currency: request.currency,
                decisionNote: request.decisionNote,
                executionError: request.executionError,
                createdAt: request.createdAt,
                decidedAt: request.decidedAt,
              },
              actions: request.actions.map((a) => ({ action: a.action, comment: a.comment, createdAt: a.createdAt })),
            },
          };
        }
        const [pending, pendingCount] = await Promise.all([
          deps.prisma.approvalRequest.findMany({ where: { businessId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 20 }),
          deps.prisma.approvalRequest.count({ where: { businessId, status: 'PENDING' } }),
        ]);
        return {
          ok: true,
          data: {
            pendingCount,
            requests: pending.map((r) => ({
              id: r.id,
              actionType: r.actionType,
              title: r.title,
              executionClass: r.executionClass,
              amount: r.amount,
              currency: r.currency,
              createdAt: r.createdAt,
              expiresAt: r.expiresAt,
            })),
          },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        if (d.approval) {
          const a = d.approval;
          return `Approval ${a.id} — ${a.title}: status ${a.status} (${a.executionClass === 'C' ? 'human approval required' : 'policy-controlled'}), action "${a.actionType}"${a.amount ? `, amount ${money(a.amount)} ${a.currency}` : ''}${a.executionError ? `. Execution error: ${a.executionError}` : ''}.`;
        }
        if (d.pendingCount === 0) return 'There are no approval requests waiting for a decision.';
        const rows = (d.requests as any[]).slice(0, 8).map((r) => `- [${r.executionClass}] ${r.title} (${r.id})${r.amount ? ` — ${money(r.amount)} ${r.currency}` : ''}`);
        return [`${d.pendingCount} approval request${d.pendingCount === 1 ? '' : 's'} waiting for a human decision:`, ...rows].join('\n');
      },
    },
    {
      name: 'search_transactions',
      description: 'Search recorded journal entries (draft and posted) by description, reference, entry number or line description.',
      executionClass: 'A',
      permission: 'journals:read',
      parameters: z.object({
        query: z.string().trim().min(2).max(120),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      }),
      async execute(args: { query: string; limit: number }): Promise<AgentToolResult> {
        const q = args.query;
        const entries = await deps.prisma.journalEntry.findMany({
          where: {
            businessId,
            OR: [
              { description: { contains: q, mode: 'insensitive' } },
              { reference: { contains: q, mode: 'insensitive' } },
              { entryNumber: { contains: q, mode: 'insensitive' } },
              { lines: { some: { description: { contains: q, mode: 'insensitive' } } } },
            ],
          },
          include: { lines: { include: { account: { select: { code: true, name: true } } } } },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
          take: args.limit,
        });
        return {
          ok: true,
          data: {
            query: q,
            count: entries.length,
            transactions: entries.map((e) => ({
              id: e.id,
              entryNumber: e.entryNumber,
              date: fmtDate(e.date),
              description: e.description,
              reference: e.reference,
              status: e.status,
              totalDebit: e.totalDebit,
              currency: e.currency,
              lines: e.lines.map((l) => ({ account: `${l.account.code} ${l.account.name}`, description: l.description, debit: l.debit, credit: l.credit })),
            })),
          },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        if (d.count === 0) return `No transactions matched "${d.query}".`;
        const rows = (d.transactions as any[]).slice(0, 8).map((t) => `- ${t.entryNumber} ${t.date} [${t.status}] ${t.description} — ${money(t.totalDebit)} ${t.currency}`);
        return [`Found ${d.count} transaction${d.count === 1 ? '' : 's'} matching "${d.query}":`, ...rows].join('\n');
      },
    },
    {
      name: 'create_draft_journal',
      description:
        'Create a balanced DRAFT journal entry (not posted). Lines reference accounts by code, exact name or id. Debits must equal credits. Example: {"date":"2026-01-15","description":"Cash sale","lines":[{"account":"1000","debit":"1500"},{"account":"4000","credit":"1500"}]}',
      executionClass: 'A',
      permission: 'journals:create',
      parameters: z.object({
        date: dateOnlySchema.optional(),
        description: z.string().trim().min(3).max(500),
        reference: z.string().trim().max(120).optional(),
        lines: z
          .array(
            z.object({
              account: z.string().trim().min(1).max(160),
              debit: z.union([z.string(), z.number().finite()]).optional(),
              credit: z.union([z.string(), z.number().finite()]).optional(),
              description: z.string().trim().max(300).optional(),
            }),
          )
          .min(2)
          .max(100),
      }),
      async execute(args): Promise<AgentToolResult> {
        const accounts = await loadAccounts(deps.prisma, businessId);
        const resolved: Array<{ accountId: string; debit: string; credit: string; description?: string }> = [];
        for (const [index, line] of args.lines.entries()) {
          const needle = line.account.trim().toLowerCase();
          const account =
            accounts.find((a) => a.code.toLowerCase() === needle) ??
            accounts.find((a) => a.name.toLowerCase() === needle) ??
            accounts.find((a) => a.id === line.account.trim());
          if (!account) {
            const options = accounts.filter((a) => a.isActive).slice(0, 8).map((a) => `${a.code} ${a.name}`).join(', ');
            return { ok: false, code: 'ACCOUNT_NOT_FOUND', error: `Line ${index + 1}: account "${line.account}" was not found. Use an exact account code or name (e.g. ${options}).` };
          }
          resolved.push({
            accountId: account.id,
            debit: line.debit === undefined ? '0' : String(line.debit),
            credit: line.credit === undefined ? '0' : String(line.credit),
            description: line.description,
          });
        }
        const date = args.date ?? tenant.today;
        try {
          const entry = await deps.prisma.$transaction((tx) =>
            createJournalEntry(tx, {
              tenant,
              date,
              description: args.description,
              reference: args.reference ?? null,
              lines: resolved,
              source: 'MANUAL',
              posted: false,
              actorId: tenant.actorId,
            }),
          );
          return {
            ok: true,
            data: {
              id: entry.id,
              entryNumber: entry.entryNumber,
              date: fmtDate(entry.date),
              description: entry.description,
              status: entry.status,
              totalDebit: entry.totalDebit,
              totalCredit: entry.totalCredit,
              currency: entry.currency,
              lines: entry.lines.map((l) => {
                const acc = accounts.find((a) => a.id === l.accountId);
                return { account: acc ? `${acc.code} ${acc.name}` : l.accountId, debit: l.debit, credit: l.credit };
              }),
              note: 'Saved as a DRAFT. It does not affect the ledger until posted (posting may require human approval).',
            },
          };
        } catch (error) {
          return { ok: false, code: 'JOURNAL_REJECTED', error: error instanceof Error ? error.message : 'Journal validation failed' };
        }
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        const lines = (d.lines as any[]).map((l) => `  ${l.account}: Dr ${money(l.debit)} / Cr ${money(l.credit)}`).join('\n');
        return `Draft journal ${d.entryNumber} (id ${d.id}) created for ${d.date}: ${d.description}\n${lines}\nIt is a DRAFT and has not been posted.`;
      },
    },
    {
      name: 'draft_email',
      description: 'Prepare an email draft (recipient, subject, body). This never sends the email and does not save it to a mailbox.',
      executionClass: 'A',
      permission: 'assistant:use',
      parameters: z.object({
        to: z.string().trim().email(),
        subject: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(10000),
      }),
      async execute(args): Promise<AgentToolResult> {
        return {
          ok: true,
          data: {
            status: 'DRAFT',
            draft: { to: args.to, subject: args.subject, body: args.body },
            note: 'Nothing has been sent. Sending requires a separate action and, under the default policy, human approval.',
          },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        return `Email draft prepared (not sent):\nTo: ${d.draft.to}\nSubject: ${d.draft.subject}\n\n${d.draft.body}\n\n${d.note}`;
      },
    },
    {
      name: 'post_journal',
      description: 'Post a DRAFT journal entry to the general ledger. Class B: executes immediately only if the business policy auto-approves journal.post; otherwise an approval request is created for a human.',
      executionClass: 'B',
      actionType: 'journal.post',
      permission: 'journals:post',
      parameters: z.object({ journalId: idSchema, reason: z.string().trim().max(500).optional() }),
      async execute(args): Promise<AgentToolResult> {
        const result = await deps.prisma.$transaction(async (tx) => {
          const entry = await postJournalEntry(tx, tenant, args.journalId);
          return entry;
        });
        return { ok: true, data: { journalId: result.id, entryNumber: result.entryNumber, status: result.status, postedAt: result.postedAt, note: 'Journal posted to the ledger.' } };
      },
      describeApproval(args) {
        return {
          title: `Post journal ${args.journalId}`,
          description: `Yvonne requests approval to post journal entry ${args.journalId} to the general ledger. Posted entries affect financial reports and cannot be edited or deleted.`,
          reason: args.reason,
          payload: { journalId: args.journalId, reason: args.reason ?? null },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        return `Journal ${d.entryNumber} (${d.journalId}) is now ${d.status}.`;
      },
    },
    {
      name: 'send_email',
      description: 'Send an email from the organization’s connected email account. Class B: requires an active email.send policy to auto-send; otherwise an approval request is created for a human.',
      executionClass: 'B',
      actionType: 'email.send',
      permission: 'communications:send',
      parameters: z.object({
        to: z.string().trim().email(),
        subject: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(10000),
        reason: z.string().trim().max(500).optional(),
      }),
      async execute(args): Promise<AgentToolResult> {
        const sent = await sendApprovedEmail(deps, tenant, { to: args.to, subject: args.subject, body: args.body });
        return { ok: true, data: { status: 'SENT', ...sent } };
      },
      describeApproval(args) {
        return {
          title: `Send email to ${args.to}`,
          description: `Yvonne requests approval to send an email to ${args.to} with subject "${args.subject}". The message will be sent from the organization's connected email account.`,
          reason: args.reason,
          payload: { to: args.to, subject: args.subject, body: args.body, reason: args.reason ?? null },
          evidence: { preview: args.body.slice(0, 500) },
        };
      },
      formatResult(data) {
        const d = data as Record<string, any>;
        return `Email sent to ${d.to} from ${d.from} (subject: ${d.subject}).`;
      },
    },
    {
      name: 'close_period',
      description: 'Close an accounting period so no further journals can be posted in it. Class C: always requires human approval.',
      executionClass: 'C',
      actionType: 'period.close',
      permission: 'periods:close',
      parameters: z.object({ periodId: idSchema, reason: z.string().trim().max(500).optional() }),
      async execute(args): Promise<AgentToolResult> {
        const period = await deps.prisma.$transaction((tx) => closePeriod(tx, tenant, args.periodId));
        return { ok: true, data: { periodId: period.id, name: period.name, status: period.status } };
      },
      describeApproval(args) {
        return {
          title: 'Close accounting period',
          description: `Yvonne requests approval to close accounting period ${args.periodId}. Closing prevents further posting in the period; it is not a statutory filing.`,
          reason: args.reason,
          payload: { periodId: args.periodId, reason: args.reason ?? null },
        };
      },
    },
    {
      name: 'approve_payroll_run',
      description: 'Approve and post a payroll run (wages journal). Class C: always requires human approval.',
      executionClass: 'C',
      actionType: 'payroll.approve',
      permission: 'payroll:approve',
      parameters: z.object({ payrollRunId: idSchema, reason: z.string().trim().max(500).optional() }),
      async execute(args): Promise<AgentToolResult> {
        const run = await postApprovedPayrollRun(deps, tenant, args.payrollRunId);
        return { ok: true, data: { payrollRunId: run.id, runNumber: run.runNumber, status: run.status, journalEntryId: run.journalEntryId } };
      },
      describeApproval(args) {
        return {
          title: 'Approve payroll run',
          description: `Yvonne requests approval to approve and post payroll run ${args.payrollRunId}. This records the wages journal and marks the run approved.`,
          reason: args.reason,
          payload: { payrollRunId: args.payrollRunId, reason: args.reason ?? null },
        };
      },
    },
  ];

  return tools;
}

export { periodArgs, Errors };
