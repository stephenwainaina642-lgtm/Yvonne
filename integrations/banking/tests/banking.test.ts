import { describe, expect, it } from 'vitest';
import { suggestBankMatches, reconcileBalances, sumBankTransactions, parseBankStatementCsv } from '../src/index';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('@yvonne/integration-banking', () => {
  it('suggests matches only when amount and direction agree', () => {
    const suggestions = suggestBankMatches(
      [
        { id: 'tx1', date: d('2026-05-02'), description: 'Payment from Acme Ltd INV-2041', reference: 'INV-2041', amount: '58000' },
        { id: 'tx2', date: d('2026-05-03'), description: 'Bank charges', amount: '-1500' },
        { id: 'tx3', date: d('2026-05-04'), description: 'Unrelated large credit', amount: '999999' },
      ],
      [
        { id: 'je1', date: d('2026-05-01'), description: 'Customer receipt Acme Ltd', reference: 'INV-2041', bankAmount: '58000' },
        { id: 'je2', date: d('2026-05-03'), description: 'Bank charges', bankAmount: '-1500' },
        { id: 'je3', date: d('2026-05-02'), description: 'Acme payment opposite direction', bankAmount: '-58000' },
        { id: 'je4', date: d('2026-05-20'), description: 'Acme but too far apart', bankAmount: '58000' },
      ],
    );
    const tx1 = suggestions.filter((s) => s.transactionId === 'tx1');
    expect(tx1).toHaveLength(1);
    expect(tx1[0]?.journalEntryId).toBe('je1');
    expect(tx1[0]?.score).toBeGreaterThan(0.9);
    expect(tx1[0]?.reasons).toEqual(['amount', 'date', 'description']);
    const tx2 = suggestions.find((s) => s.transactionId === 'tx2');
    expect(tx2?.journalEntryId).toBe('je2');
    expect(suggestions.some((s) => s.transactionId === 'tx3')).toBe(false);
  });

  it('reconciles statement closing vs book balance and sums signed transactions', () => {
    const rec = reconcileBalances({ statementClosingBalance: '104500.50', bookBalance: '104200.25' });
    expect(rec.difference).toBe('300.2500');
    expect(sumBankTransactions([{ amount: '100.50' }, { amount: '-40.25' }]).toFixed(2)).toBe('60.25');
  });

  it('re-exports the deterministic bank CSV parser', () => {
    const result = parseBankStatementCsv('Date,Description,Amount\n2026-05-01,Deposit,1000\n');
    expect(result.rows).toHaveLength(1);
    expect(result.errors).toEqual([]);
  });
});
