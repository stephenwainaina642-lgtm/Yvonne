import { describe, expect, it } from 'vitest';
import { validateJournal, type LedgerAccount } from '@yvonne/accounting-engine';
import { buildEcommerceJournalDraft, parseShopifyOrder } from '../src/index';

const order = {
  id: 5001,
  name: '#5001',
  currency: 'USD',
  subtotal_price: '120.00',
  total_tax: '10.20',
  total_price: '130.20',
  financial_status: 'paid',
  gateway: 'stripe',
  processed_at: '2026-05-04T12:00:00Z',
};

const accounts: LedgerAccount[] = [
  { id: 'bank', code: '1010', name: 'Bank', type: 'ASSET', normalBalance: 'DEBIT' },
  { id: 'sales', code: '4000', name: 'Sales', type: 'INCOME', normalBalance: 'CREDIT' },
  { id: 'vat', code: '2100', name: 'Tax Payable', type: 'LIABILITY', normalBalance: 'CREDIT' },
];

describe('@yvonne/integration-ecommerce', () => {
  it('normalizes a paid Shopify order', () => {
    const parsed = parseShopifyOrder(order);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.order).toMatchObject({ externalId: '5001', orderNumber: '#5001', currency: 'USD', paymentMethod: 'CARD' });
    expect(parsed.order.grossTotal.toFixed(2)).toBe('130.20');
  });

  it('rejects unpaid orders and unreconciled totals', () => {
    expect(parseShopifyOrder({ ...order, financial_status: 'pending' })).toMatchObject({ ok: false });
    const bad = parseShopifyOrder({ ...order, total_price: '999.00' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('do not reconcile');
  });

  it('builds balanced journal drafts using the shared sales mapping', () => {
    const parsed = parseShopifyOrder(order);
    if (!parsed.ok) throw new Error(parsed.error);
    const draft = buildEcommerceJournalDraft(parsed.order, {
      paymentAccounts: { CARD: 'bank' },
      revenueAccountId: 'sales',
      taxAccountId: 'vat',
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const check = validateJournal({
      accounts,
      lines: draft.draft.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })),
    });
    expect(check.ok).toBe(true);
    expect(draft.draft.lines[0]).toMatchObject({ accountId: 'bank', debit: '130.2000' });
    expect(draft.draft.lines[1]).toMatchObject({ accountId: 'sales', credit: '120.0000' });
    expect(draft.draft.lines[2]).toMatchObject({ accountId: 'vat', credit: '10.2000' });
  });
});
