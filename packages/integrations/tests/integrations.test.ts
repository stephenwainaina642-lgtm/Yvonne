import { describe, expect, it } from 'vitest';
import { validateJournal, type LedgerAccount } from '@yvonne/accounting-engine';
import {
  NexaPosClient,
  buildNexaPosJournalDraft,
  getNexaPosConfig,
  hmacSha256Hex,
  parseNexaPosSaleEvent,
  signWebhookPayload,
  verifyWebhookSignature,
  type NexaPosPostingMapping,
} from '../src/index';

const secret = 'whsec_test_secret';

const accounts: LedgerAccount[] = [
  { id: 'cash', code: '1000', name: 'Cash', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'CASH' },
  { id: 'bank', code: '1010', name: 'Bank', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'BANK' },
  { id: 'sales', code: '4000', name: 'Sales', type: 'INCOME', normalBalance: 'CREDIT' },
  { id: 'vat', code: '2100', name: 'VAT Payable', type: 'LIABILITY', normalBalance: 'CREDIT' },
];

const mapping: NexaPosPostingMapping = {
  paymentAccounts: { CASH: 'cash', CARD: 'bank', BANK_TRANSFER: 'bank', MOBILE_MONEY: 'bank', OTHER: 'cash' },
  revenueAccountId: 'sales',
  taxAccountId: 'vat',
};

const salePayload = {
  id: 'evt_1001',
  type: 'sale.completed',
  createdAt: '2026-05-01T10:30:00.000Z',
  data: {
    saleId: 'S-9001',
    currency: 'kes',
    paymentMethod: 'cash',
    reference: 'REC-1',
    items: [
      { description: 'Coffee beans 1kg', quantity: 2, unitPrice: 500, taxRate: 16 },
      { description: 'Paper filters', quantity: 1, unitPrice: 0, taxRate: 16 },
    ],
  },
};

describe('webhook signatures', () => {
  it('signs and verifies a payload with timestamp tolerance', () => {
    const body = JSON.stringify({ hello: 'world' });
    const now = 1_800_000_000;
    const header = signWebhookPayload(secret, body, now);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature({ secret, rawBody: body, header, nowSeconds: now })).toEqual({ valid: true });
    expect(verifyWebhookSignature({ secret, rawBody: body, header, nowSeconds: now + 299 })).toEqual({ valid: true });
    expect(verifyWebhookSignature({ secret, rawBody: body, header, nowSeconds: now + 301 })).toEqual({
      valid: false,
      reason: 'TIMESTAMP_OUT_OF_RANGE',
    });
  });

  it('rejects tampered bodies, wrong secrets and malformed headers', () => {
    const body = '{"amount":100}';
    const header = signWebhookPayload(secret, body, 1_800_000_000);
    expect(verifyWebhookSignature({ secret, rawBody: '{"amount":101}', header, nowSeconds: 1_800_000_000 })).toEqual({
      valid: false,
      reason: 'SIGNATURE_MISMATCH',
    });
    expect(verifyWebhookSignature({ secret: 'other', rawBody: body, header, nowSeconds: 1_800_000_000 }).valid).toBe(false);
    expect(verifyWebhookSignature({ secret, rawBody: body, header: undefined })).toEqual({ valid: false, reason: 'MISSING_SIGNATURE' });
    expect(verifyWebhookSignature({ secret, rawBody: body, header: 'nonsense' })).toEqual({ valid: false, reason: 'MALFORMED_SIGNATURE' });
    // Legacy bare hex HMAC of the raw body.
    expect(verifyWebhookSignature({ secret, rawBody: body, header: hmacSha256Hex(secret, body) })).toEqual({ valid: true });
    expect(verifyWebhookSignature({ secret, rawBody: body, header: `sha256=${hmacSha256Hex(secret, body)}` })).toEqual({ valid: true });
  });
});

describe('nexaPOS event normalization', () => {
  it('parses and validates a sale with line items', () => {
    const parsed = parseNexaPosSaleEvent(salePayload);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.currency).toBe('KES');
    expect(parsed.value.paymentMethod).toBe('CASH');
    expect(parsed.value.netTotal.toFixed(2)).toBe('1000.00');
    expect(parsed.value.taxTotal.toFixed(2)).toBe('160.00');
    expect(parsed.value.grossTotal.toFixed(2)).toBe('1160.00');
    expect(parsed.value.items).toHaveLength(2);
  });

  it('rejects unsupported types, bad currencies, missing ids and inconsistent totals', () => {
    expect(parseNexaPosSaleEvent({ ...salePayload, type: 'inventory.adjusted' })).toMatchObject({ ok: false });
    expect(parseNexaPosSaleEvent({ ...salePayload, id: '' })).toMatchObject({ ok: false });
    expect(parseNexaPosSaleEvent({ ...salePayload, data: { ...salePayload.data, currency: 'US' } })).toMatchObject({ ok: false });
    expect(parseNexaPosSaleEvent({ ...salePayload, data: { ...salePayload.data, paymentMethod: 'CRYPTO' } })).toMatchObject({ ok: false });
    const mismatch = parseNexaPosSaleEvent({ ...salePayload, data: { ...salePayload.data, total: 999 } });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error).toContain('does not reconcile');
    const refundMissing = parseNexaPosSaleEvent({
      ...salePayload,
      type: 'sale.refunded',
      data: { ...salePayload.data, total: 1160 },
    });
    expect(refundMissing.ok).toBe(false);
  });

  it('accepts aggregate-only payloads when subtotal and taxTotal are consistent', () => {
    const parsed = parseNexaPosSaleEvent({
      id: 'evt_2',
      type: 'sale.completed',
      createdAt: '2026-05-01T10:30:00.000Z',
      data: { saleId: 'S-2', currency: 'USD', paymentMethod: 'card', subtotal: 100, taxTotal: 8.5, total: 108.5 },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.grossTotal.toFixed(2)).toBe('108.50');
  });
});

describe('nexaPOS journal drafts', () => {
  it('builds a balanced sale journal draft from items', () => {
    const parsed = parseNexaPosSaleEvent(salePayload);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = buildNexaPosJournalDraft(parsed.value, mapping);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { draft } = result;
    expect(draft.currency).toBe('KES');
    expect(draft.reference).toBe('NEXAPOS-S-9001');
    expect(draft.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ['cash', '1160.0000', '0.0000'],
      ['sales', '0.0000', '1000.0000'],
      ['vat', '0.0000', '160.0000'],
    ]);
    const check = validateJournal({
      accounts,
      exchangeRate: '1',
      lines: draft.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })),
    });
    expect(check.ok).toBe(true);
  });

  it('builds a balanced refund draft that reverses the original entry', () => {
    const refund = parseNexaPosSaleEvent({
      id: 'evt_2002',
      type: 'sale.refunded',
      createdAt: '2026-05-02T09:00:00.000Z',
      data: {
        saleId: 'S-9001-R',
        originalSaleId: 'S-9001',
        currency: 'KES',
        paymentMethod: 'card',
        reason: 'Damaged item',
        subtotal: 1000,
        taxTotal: 160,
      },
    });
    if (!refund.ok) throw new Error(refund.error);
    const result = buildNexaPosJournalDraft(refund.value, mapping);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.description).toContain('Damaged item');
    expect(result.draft.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ['sales', '1000.0000', '0.0000'],
      ['vat', '160.0000', '0.0000'],
      ['bank', '0.0000', '1160.0000'],
    ]);
    const check = validateJournal({
      accounts,
      lines: result.draft.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })),
    });
    expect(check.ok).toBe(true);
  });

  it('refuses to build drafts when mappings are missing', () => {
    const parsed = parseNexaPosSaleEvent(salePayload);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(buildNexaPosJournalDraft(parsed.value, { ...mapping, paymentAccounts: {} })).toMatchObject({ ok: false });
    expect(buildNexaPosJournalDraft(parsed.value, { ...mapping, taxAccountId: '' })).toMatchObject({ ok: false });
  });

  it('uses the configured exchange rate and remains balanced in base currency after rounding', () => {
    const parsed = parseNexaPosSaleEvent({
      ...salePayload,
      data: {
        saleId: 'S-FX',
        currency: 'USD',
        paymentMethod: 'cash',
        subtotal: '100.3333',
        taxTotal: '16.0533',
        total: '116.3866',
      },
    });
    if (!parsed.ok) throw new Error(parsed.error);
    const result = buildNexaPosJournalDraft(parsed.value, mapping, '129.12345');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const check = validateJournal({
      accounts,
      exchangeRate: '129.12345',
      lines: result.draft.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })),
    });
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.baseTotalDebit.eq(check.baseTotalCredit)).toBe(true);
  });
});

describe('NexaPosClient', () => {
  it('returns null config without a base URL', () => {
    expect(getNexaPosConfig({})).toBeNull();
    expect(getNexaPosConfig({ NEXAPOS_API_BASE_URL: 'https://pos.example.com/' })).toEqual({
      baseUrl: 'https://pos.example.com',
      apiKey: undefined,
    });
  });

  it('fetches a sales page, validates events and reports rejected entries', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify({ data: [salePayload, { ...salePayload, id: 'evt_bad', type: 'bad.type' }], nextCursor: 'cursor-2' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const client = new NexaPosClient({ baseUrl: 'https://pos.example.com', apiKey: 'secret-key' }, fakeFetch);
    const page = await client.fetchSalesPage({ since: new Date('2026-05-01T00:00:00Z'), cursor: 'cursor-1', limit: 50 });
    expect(page.sales).toHaveLength(1);
    expect(page.rejected).toEqual([{ index: 1, error: 'Unsupported nexaPOS event type "bad.type"' }]);
    expect(page.nextCursor).toBe('cursor-2');
    expect(calls[0]?.url).toContain('/api/sales?limit=50&since=2026-05-01T00%3A00%3A00.000Z&cursor=cursor-1');
    expect(calls[0]?.headers.Authorization).toBe('Bearer secret-key');
  });

  it('throws on non-OK API responses', async () => {
    const fakeFetch = (async () => new Response('server error', { status: 500 })) as typeof fetch;
    const client = new NexaPosClient({ baseUrl: 'https://pos.example.com' }, fakeFetch);
    await expect(client.fetchSalesPage()).rejects.toThrow(/nexaPOS API 500/);
  });
});
