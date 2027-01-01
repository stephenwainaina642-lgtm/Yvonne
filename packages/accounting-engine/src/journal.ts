import {
  Decimal,
  Errors,
  dec,
  roundLedger,
  type AccountingErrorCode,
  type DecimalInput,
} from '@yvonne/shared';
import type { JournalLineInput, LedgerAccount, NormalizedJournalLine } from './types';

export interface JournalValidationError {
  code: AccountingErrorCode;
  message: string;
  lineIndex?: number;
}

export type JournalValidationResult =
  | {
      ok: true;
      lines: NormalizedJournalLine[];
      totalDebit: Decimal;
      totalCredit: Decimal;
      baseTotalDebit: Decimal;
      baseTotalCredit: Decimal;
    }
  | {
      ok: false;
      errors: JournalValidationError[];
    };

export interface ValidateJournalParams {
  lines: JournalLineInput[];
  accounts: LedgerAccount[];
  exchangeRate?: DecimalInput;
}

/**
 * Apply a deterministic rounding allocation so that converted base-currency
 * debits and credits remain equal after per-line rounding.
 */
export function convertLinesToBase(
  lines: Array<{ debit: Decimal; credit: Decimal }>,
  exchangeRate: DecimalInput,
): Array<{ baseDebit: Decimal; baseCredit: Decimal }> {
  const rate = dec(exchangeRate);
  if (rate.lte(0)) throw Errors.unprocessable('Exchange rate must be greater than zero', 'INVALID_AMOUNT');

  const converted = lines.map((line) => ({
    baseDebit: roundLedger(line.debit.times(rate)),
    baseCredit: roundLedger(line.credit.times(rate)),
  }));

  let totalDebit = new Decimal(0);
  let totalCredit = new Decimal(0);
  for (const line of converted) {
    totalDebit = totalDebit.plus(line.baseDebit);
    totalCredit = totalCredit.plus(line.baseCredit);
  }

  const diff = totalDebit.minus(totalCredit);
  if (!diff.isZero()) {
    if (diff.gt(0)) {
      // Credits are short — adjust the largest credit line.
      let target = -1;
      for (let i = 0; i < converted.length; i += 1) {
        const line = converted[i]!;
        if (line.baseCredit.gt(0) && (target === -1 || line.baseCredit.gt(converted[target]!.baseCredit))) {
          target = i;
        }
      }
      if (target >= 0) converted[target]!.baseCredit = converted[target]!.baseCredit.plus(diff);
    } else {
      // Debits are short — adjust the largest debit line.
      const absDiff = diff.abs();
      let target = -1;
      for (let i = 0; i < converted.length; i += 1) {
        const line = converted[i]!;
        if (line.baseDebit.gt(0) && (target === -1 || line.baseDebit.gt(converted[target]!.baseDebit))) {
          target = i;
        }
      }
      if (target >= 0) converted[target]!.baseDebit = converted[target]!.baseDebit.plus(absDiff);
    }
  }

  return converted;
}

/**
 * Validate a journal against double-entry rules.
 *
 * Rules enforced:
 *  • At least two lines.
 *  • Every account exists in the supplied chart of accounts.
 *  • Each line has a non-negative debit or credit — never both, never neither.
 *  • Total debits equal total credits (in transaction currency and base currency).
 *  • Exchange rate must be positive.
 */
export function validateJournal(params: ValidateJournalParams): JournalValidationResult {
  const errors: JournalValidationError[] = [];
  const accountMap = new Map(params.accounts.map((a) => [a.id, a]));
  const exchangeRate = params.exchangeRate === undefined ? new Decimal(1) : dec(params.exchangeRate);

  if (!exchangeRate.isFinite() || exchangeRate.lte(0)) {
    errors.push({ code: 'INVALID_AMOUNT', message: 'Exchange rate must be greater than zero' });
  }

  if (!params.lines || params.lines.length < 2) {
    errors.push({ code: 'EMPTY_JOURNAL', message: 'A journal entry requires at least two lines' });
    return { ok: false, errors };
  }

  const parsed: Array<{ accountId: string; description?: string; debit: Decimal; credit: Decimal }> = [];

  params.lines.forEach((line, index) => {
    if (!accountMap.has(line.accountId)) {
      errors.push({
        code: 'ACCOUNT_NOT_FOUND',
        message: `Account "${line.accountId}" does not exist in this business`,
        lineIndex: index,
      });
    }

    let debit: Decimal;
    let credit: Decimal;
    try {
      debit = roundLedger(line.debit ?? 0);
      credit = roundLedger(line.credit ?? 0);
    } catch {
      errors.push({
        code: 'INVALID_LINE_AMOUNT',
        message: `Line ${index + 1} has an invalid numeric amount`,
        lineIndex: index,
      });
      return;
    }

    if (debit.isNegative() || credit.isNegative()) {
      errors.push({
        code: 'INVALID_LINE_AMOUNT',
        message: `Line ${index + 1} cannot have a negative debit or credit`,
        lineIndex: index,
      });
      return;
    }
    if (debit.gt(0) && credit.gt(0)) {
      errors.push({
        code: 'BOTH_DEBIT_AND_CREDIT',
        message: `Line ${index + 1} cannot contain both a debit and a credit`,
        lineIndex: index,
      });
      return;
    }
    if (debit.isZero() && credit.isZero()) {
      errors.push({
        code: 'ZERO_AMOUNT_LINE',
        message: `Line ${index + 1} must have either a debit or a credit amount`,
        lineIndex: index,
      });
      return;
    }

    parsed.push({
      accountId: line.accountId,
      description: line.description ?? undefined,
      debit,
      credit,
    });
  });

  if (errors.length > 0) return { ok: false, errors };

  const totalDebit = parsed.reduce((acc, l) => acc.plus(l.debit), new Decimal(0));
  const totalCredit = parsed.reduce((acc, l) => acc.plus(l.credit), new Decimal(0));

  if (!totalDebit.eq(totalCredit)) {
    errors.push({
      code: 'UNBALANCED_JOURNAL',
      message: `Journal is not balanced: debits ${totalDebit.toFixed(4)} ≠ credits ${totalCredit.toFixed(4)}`,
    });
    return { ok: false, errors };
  }

  if (totalDebit.isZero()) {
    errors.push({ code: 'EMPTY_JOURNAL', message: 'Journal total must be greater than zero' });
    return { ok: false, errors };
  }

  const baseLines = convertLinesToBase(parsed, exchangeRate);
  const lines: NormalizedJournalLine[] = parsed.map((line, i) => ({
    accountId: line.accountId,
    description: line.description,
    debit: line.debit,
    credit: line.credit,
    baseDebit: baseLines[i]!.baseDebit,
    baseCredit: baseLines[i]!.baseCredit,
  }));

  const baseTotalDebit = lines.reduce((acc, l) => acc.plus(l.baseDebit), new Decimal(0));
  const baseTotalCredit = lines.reduce((acc, l) => acc.plus(l.baseCredit), new Decimal(0));

  if (!baseTotalDebit.eq(baseTotalCredit)) {
    errors.push({
      code: 'UNBALANCED_JOURNAL',
      message: 'Base-currency debits and credits do not match after conversion',
    });
    return { ok: false, errors };
  }

  return { ok: true, lines, totalDebit, totalCredit, baseTotalDebit, baseTotalCredit };
}

/** Build the line set for a reversal: swap debit and credit on every line. */
export function buildReversalLines(lines: Array<{ accountId: string; description?: string | null; debit: DecimalInput; credit: DecimalInput }>): Array<{
  accountId: string;
  description?: string;
  debit: string;
  credit: string;
}> {
  return lines.map((line) => ({
    accountId: line.accountId,
    description: line.description ? `Reversal: ${line.description}` : 'Reversal',
    debit: roundLedger(line.credit).toFixed(4),
    credit: roundLedger(line.debit).toFixed(4),
  }));
}

/**
 * Deterministic FX gain/loss on settling a foreign-currency balance.
 * Positive result = gain (settled for less base currency than recorded);
 * negative result = loss.
 */
export function fxGainLossOnSettlement(params: {
  originalBaseAmount: DecimalInput;
  settlementBaseAmount: DecimalInput;
}): Decimal {
  // A liability/receivable recorded at originalBaseAmount settled with
  // settlementBaseAmount: paying less than recorded is a gain.
  return roundLedger(dec(params.originalBaseAmount).minus(dec(params.settlementBaseAmount)));
}
