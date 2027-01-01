import { Decimal, dec } from '@yvonne/shared';

export { parseBankStatementCsv, type ParsedBankTransaction } from '@yvonne/documents';

export interface MatchableTransaction {
  id: string;
  date: Date;
  description: string;
  reference?: string | null;
  /** Signed amount: positive = money in (debit to bank), negative = money out. */
  amount: string;
}

export interface MatchableJournalEntry {
  id: string;
  entryNumber?: string;
  date: Date;
  description: string;
  reference?: string | null;
  /** Net effect on the bank GL account in base currency: positive = inflow. */
  bankAmount: string;
}

export interface MatchSuggestion {
  transactionId: string;
  journalEntryId: string;
  score: number;
  reasons: string[];
  amountDifference: string;
}

const DAY_MS = 86_400_000;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'payment', 'payments', 'transfer', 'bank', 'ref', 'reference',
  'via', 'into', 'deposit', 'credit', 'debit', 'pos', 'mobile', 'money', 'invoice', 'inv', 'to', 'of',
]);

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length >= 3 && !STOP_WORDS.has(raw) && !/^\d+$/.test(raw)) out.add(raw);
  }
  return out;
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/**
 * Deterministic bank-to-ledger matching suggestions.
 *
 * Scoring:
 *  • exact amount and same direction: 0.55 (required — mismatched amounts are never suggested)
 *  • date proximity within 0–1 day: 0.25, decaying to 0 at 7 days
 *  • description/reference token overlap: up to 0.20
 *
 * The score is a heuristic ranking, not a guarantee. Suggestions ≥ 0.55 are
 * returned; the caller still records an explicit human or policy-controlled
 * match decision.
 */
export function suggestBankMatches(
  transactions: MatchableTransaction[],
  entries: MatchableJournalEntry[],
  options: { minScore?: number; maxDateDistanceDays?: number } = {},
): MatchSuggestion[] {
  const minScore = options.minScore ?? 0.55;
  const maxDays = options.maxDateDistanceDays ?? 7;
  const suggestions: MatchSuggestion[] = [];

  for (const tx of transactions) {
    const txAmount = dec(tx.amount);
    if (txAmount.isZero()) continue;
    const txTokens = tokens(`${tx.description} ${tx.reference ?? ''}`);
    const txTime = tx.date.getTime();

    for (const entry of entries) {
      const entryAmount = dec(entry.bankAmount);
      if (!entryAmount.eq(txAmount)) continue;

      const daysApart = Math.abs(txTime - entry.date.getTime()) / DAY_MS;
      if (daysApart > maxDays) continue;

      const reasons: string[] = ['amount'];
      let score = 0.55;
      const dateScore = daysApart <= 1 ? 0.25 : Math.max(0, 0.25 * (1 - (daysApart - 1) / (maxDays - 1)));
      if (dateScore > 0.02) {
        score += dateScore;
        reasons.push('date');
      }
      const textScore = similarity(txTokens, tokens(`${entry.description} ${entry.reference ?? ''}`)) * 0.2;
      if (textScore > 0.01) {
        score += textScore;
        reasons.push('description');
      }
      const rounded = Number(Math.min(1, score).toFixed(3));
      if (rounded >= minScore) {
        suggestions.push({
          transactionId: tx.id,
          journalEntryId: entry.id,
          score: rounded,
          reasons,
          amountDifference: dec(txAmount).minus(entryAmount).toFixed(4),
        });
      }
    }
  }

  return suggestions.sort((a, b) => b.score - a.score);
}

/**
 * Reconcile a bank account: book balance = opening balance + sum of matched
 * ledger money movements? In Yvonne the statement closing balance is compared
 * to the ledger bank GL balance. Returns the difference (closing − book).
 */
export function reconcileBalances(params: {
  statementClosingBalance: string;
  bookBalance: string;
}): { difference: string; adjustedBookBalance: string } {
  const closing = dec(params.statementClosingBalance);
  const book = dec(params.bookBalance);
  return {
    difference: closing.minus(book).toFixed(4),
    adjustedBookBalance: book.toFixed(4),
  };
}

/** Sum signed bank transaction amounts. */
export function sumBankTransactions(transactions: Array<{ amount: string }>): Decimal {
  return transactions.reduce((acc, t) => acc.plus(dec(t.amount)), new Decimal(0));
}
