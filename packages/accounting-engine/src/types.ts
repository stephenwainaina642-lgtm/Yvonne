import type { Decimal } from '@yvonne/shared';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export type NormalBalance = 'DEBIT' | 'CREDIT';

export interface LedgerAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  normalBalance: NormalBalance;
  subtype?: string | null;
}

export interface JournalLineInput {
  accountId: string;
  description?: string | null;
  debit: string | number | Decimal;
  credit: string | number | Decimal;
}

export interface NormalizedJournalLine {
  accountId: string;
  description?: string;
  debit: Decimal;
  credit: Decimal;
  baseDebit: Decimal;
  baseCredit: Decimal;
}

export interface LedgerLine {
  accountId: string;
  debit: string | number | Decimal;
  credit: string | number | Decimal;
  baseDebit?: string | number | Decimal;
  baseCredit?: string | number | Decimal;
  description?: string | null;
}

/** A posted journal entry as consumed by reporting functions. */
export interface PostedEntry {
  id: string;
  date: Date | string;
  description?: string;
  reference?: string | null;
  currency?: string;
  lines: LedgerLine[];
}

export interface TaggedLedgerLine extends LedgerLine {
  journalEntryId?: string;
  date?: Date | string;
  description?: string | null;
  accountCode?: string;
  accountName?: string;
}
