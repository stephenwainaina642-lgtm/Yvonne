import { addDays, formatDateOnly, parseDateOnly } from '@yvonne/shared';

export interface PeriodRange {
  from: string;
  to: string;
  label?: string;
}

function iso(date: Date): string {
  return formatDateOnly(date);
}

/**
 * Resolve simple natural-language period phrases (English and Swahili) to a
 * YYYY-MM-DD range. Returns null when no phrase is recognised.
 */
export function resolvePeriodFromText(text: string, today: string): PeriodRange | null {
  const t = text.toLowerCase();
  const now = parseDateOnly(today);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  // Explicit range: 2026-01-01 to 2026-01-31 / between X and Y
  const explicit = /(\d{4}-\d{2}-\d{2})\s*(?:to|until|had until|mpaka|-|–|—)\s*(\d{4}-\d{2}-\d{2})/.exec(t);
  if (explicit) return { from: explicit[1]!, to: explicit[2]! };

  if (/\b(today|leo)\b/.test(t)) return { from: today, to: today, label: 'today' };
  if (/\b(yesterday|jana)\b/.test(t)) {
    const d = iso(addDays(now, -1));
    return { from: d, to: d, label: 'yesterday' };
  }
  if (/\b(last month|mwezi uliopita)\b/.test(t)) {
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 0));
    return { from: iso(start), to: iso(end), label: 'last month' };
  }
  if (/\b(this month|mwezi huu)\b/.test(t)) {
    // Month-to-date: summaries should not claim future-dated activity.
    return { from: `${year}-${String(month + 1).padStart(2, '0')}-01`, to: today, label: 'this month' };
  }
  if (/\b(last (year|financial year)|mwaka uliopita)\b/.test(t)) {
    return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, label: 'last year' };
  }
  if (/\b(this year|year to date|ytd|mwaka huu)\b/.test(t)) {
    return { from: `${year}-01-01`, to: today, label: 'this year' };
  }
  if (/\b(last quarter|robo mwaka iliyopita)\b/.test(t)) {
    const q = Math.floor(month / 3);
    const startMonth = (q - 1) * 3;
    const baseYear = startMonth < 0 ? year - 1 : year;
    const sm = (startMonth + 12) % 12;
    const start = new Date(Date.UTC(baseYear, sm, 1));
    const end = new Date(Date.UTC(baseYear, sm + 3, 0));
    return { from: iso(start), to: iso(end), label: 'last quarter' };
  }
  if (/\b(this quarter|quarter to date|robo mwaka huu)\b/.test(t)) {
    const q = Math.floor(month / 3);
    const start = new Date(Date.UTC(year, q * 3, 1));
    return { from: iso(start), to: today, label: 'this quarter' };
  }
  const lastDays = /\b(?:last|past)\s+(\d{1,3})\s+days?\b/.exec(t) ?? /\bsiku\s+(\d{1,3})\s+zilizopita\b/.exec(t);
  if (lastDays) {
    const n = Math.min(Math.max(Number(lastDays[1]), 1), 366);
    return { from: iso(addDays(now, -(n - 1))), to: today, label: `last ${n} days` };
  }
  return null;
}

export function defaultMonthToDate(today: string): PeriodRange {
  const now = parseDateOnly(today);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { from: iso(start), to: today, label: 'month to date' };
}

export function defaultYearToDate(today: string): PeriodRange {
  const now = parseDateOnly(today);
  return { from: `${now.getUTCFullYear()}-01-01`, to: today, label: 'year to date' };
}

/** Parse `debit <account> <amount>` / `credit <account> <amount>` clauses from a draft-journal command. */
export interface ParsedJournalLine {
  side: 'debit' | 'credit';
  account: string;
  amount: string;
}

export interface ParsedDraftJournalCommand {
  lines: ParsedJournalLine[];
  description: string;
  date?: string;
  reference?: string;
}

/**
 * Deterministic command parser used when no LLM is configured:
 *
 *   draft journal: debit 1000 1500.00; credit 4000 1500.00; description Cash sale; date 2026-05-01
 *
 * Account references may be account codes or exact account names. Clauses are
 * separated by `;` or newlines. The resulting journal is only ever created as
 * a DRAFT by the tool handler.
 */
export function parseDraftJournalCommand(text: string): ParsedDraftJournalCommand | null {
  const lines: ParsedJournalLine[] = [];
  let description = '';
  let date: string | undefined;
  let reference: string | undefined;

  const clauseRe = /\b(debit|credit|dr|cr)\s+(.+?)\s+([0-9][0-9,]*(?:\.[0-9]{1,4})?)(?=\s*(?:;|\n|$|\b(?:debit|credit|dr|cr)\b|\bdescription\b|\bdate\b|\breference\b))/gi;
  let match: RegExpExecArray | null;
  while ((match = clauseRe.exec(text)) !== null) {
    const side = /^d/i.test(match[1]!) ? 'debit' : 'credit';
    const account = match[2]!.trim().replace(/^(to|from)\s+/i, '');
    const amount = match[3]!.replace(/,/g, '');
    if (account) lines.push({ side, account, amount });
  }
  const desc = /\bdescription\s*[:=]?\s*(.+?)(?=\s*(?:;|\n|$|\bdate\b|\breference\b))/i.exec(text);
  if (desc) description = desc[1]!.trim();
  const dateMatch = /\bdate\s*[:=]?\s*(\d{4}-\d{2}-\d{2})/i.exec(text);
  if (dateMatch) date = dateMatch[1]!;
  const refMatch = /\breference\s*[:=]?\s*([^\s;\n]+)/i.exec(text);
  if (refMatch) reference = refMatch[1]!;

  if (lines.length < 2) return null;
  return { lines, description: description || 'Draft journal prepared from assistant command', date, reference };
}

export interface ParsedEmailCommand {
  to: string;
  subject: string;
  body: string;
}

/** Parse `draft|send email to <addr> subject <subject> body <body>` commands. */
export function parseEmailCommand(text: string): ParsedEmailCommand | null {
  const m = /\bemail\s+(?:to\s+)?([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\s+subject\s*[:=]?\s*(.+?)\s+body\s*[:=]?\s*([\s\S]+)$/i.exec(text);
  if (!m) return null;
  return { to: m[1]!.toLowerCase(), subject: m[2]!.trim().slice(0, 200), body: m[3]!.trim().slice(0, 10000) };
}
