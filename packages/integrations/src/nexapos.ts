import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

export type NexaPosEventType = 'sale.completed' | 'sale.refunded';

export interface NexaPosSaleItem {
  description: string;
  quantity: Decimal;
  unitPrice: Decimal;
  taxRate: Decimal;
  netAmount: Decimal;
  taxAmount: Decimal;
}

export interface NexaPosSale {
  eventId: string;
  type: NexaPosEventType;
  occurredAt: Date;
  saleId: string;
  currency: string;
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CARD' | 'OTHER';
  reference?: string;
  netTotal: Decimal;
  taxTotal: Decimal;
  grossTotal: Decimal;
  items: NexaPosSaleItem[];
  originalSaleId?: string;
  reason?: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const EVENT_TYPES = new Set(['sale.completed', 'sale.refunded']);
const PAYMENT_METHODS = new Set(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CARD', 'OTHER']);
const CURRENCY_RE = /^[A-Z]{3}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAmount(value: unknown, field: string): Decimal {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`${field} must be a number or numeric string`);
  }
  const d = dec(value);
  if (d.isNegative()) throw new Error(`${field} cannot be negative`);
  return roundLedger(d);
}

function parseIsoDate(value: unknown, field: string): Date {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be an ISO-8601 timestamp`);
  }
  return new Date(value);
}

/**
 * Parse and validate a nexaPOS webhook body for supported accounting events.
 *
 * Expected envelope:
 *   { id, type: 'sale.completed' | 'sale.refunded', createdAt, data: {...} }
 *
 * sale.completed data:
 *   { saleId, currency, paymentMethod, reference?, items?: [{ description, quantity, unitPrice, taxRate? }],
 *     subtotal?, taxTotal?, total? }
 * sale.refunded data: same fields plus originalSaleId and reason.
 *
 * When items are supplied, totals are recomputed deterministically and any
 * supplied totals must reconcile within 0.01 (guards against inconsistent POS
 * payloads producing unbalanced books).
 */
export function parseNexaPosSaleEvent(payload: unknown): ParseResult<NexaPosSale> {
  try {
    if (!isRecord(payload)) return { ok: false, error: 'Payload must be a JSON object' };
    const eventId = payload.id;
    const type = payload.type;
    if (typeof eventId !== 'string' || eventId.trim().length < 3) {
      return { ok: false, error: 'Missing event id' };
    }
    if (typeof type !== 'string' || !EVENT_TYPES.has(type)) {
      return { ok: false, error: `Unsupported nexaPOS event type "${String(type)}"` };
    }
    const occurredAt = parseIsoDate(payload.createdAt ?? new Date().toISOString(), 'createdAt');
    const data = payload.data;
    if (!isRecord(data)) return { ok: false, error: 'Missing event data object' };

    const saleId = data.saleId;
    if (typeof saleId !== 'string' || saleId.trim().length < 1) {
      return { ok: false, error: 'Missing data.saleId' };
    }
    const currency = typeof data.currency === 'string' ? data.currency.toUpperCase() : '';
    if (!CURRENCY_RE.test(currency)) {
      return { ok: false, error: 'data.currency must be a 3-letter ISO code' };
    }
    const rawMethod = typeof data.paymentMethod === 'string' ? data.paymentMethod.toUpperCase() : '';
    if (!PAYMENT_METHODS.has(rawMethod)) {
      return { ok: false, error: `Unsupported paymentMethod "${rawMethod}"` };
    }
    const paymentMethod = rawMethod as NexaPosSale['paymentMethod'];
    const reference = typeof data.reference === 'string' && data.reference.trim() ? data.reference.trim().slice(0, 120) : undefined;

    let items: NexaPosSaleItem[] = [];
    let netTotal: Decimal;
    let taxTotal: Decimal;
    let grossTotal: Decimal;

    if (Array.isArray(data.items) && data.items.length > 0) {
      if (data.items.length > 200) return { ok: false, error: 'Too many items in sale' };
      items = data.items.map((raw, index) => {
        if (!isRecord(raw)) throw new Error(`items[${index}] must be an object`);
        const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 200) : '';
        if (!description) throw new Error(`items[${index}].description is required`);
        const quantity = parseAmount(raw.quantity ?? 1, `items[${index}].quantity`);
        if (quantity.lte(0)) throw new Error(`items[${index}].quantity must be positive`);
        const unitPrice = parseAmount(raw.unitPrice ?? 0, `items[${index}].unitPrice`);
        if (raw.taxAmount !== undefined) {
          const netAmount = roundLedger(quantity.times(unitPrice));
          const taxAmount = parseAmount(raw.taxAmount, `items[${index}].taxAmount`);
          return {
            description,
            quantity,
            unitPrice,
            taxRate: netAmount.isZero() ? dec(0) : taxAmount.dividedBy(netAmount).times(100),
            netAmount,
            taxAmount,
          };
        }
        const taxRate = parseAmount(raw.taxRate ?? 0, `items[${index}].taxRate`);
        if (taxRate.gt(100)) throw new Error(`items[${index}].taxRate cannot exceed 100`);
        const netAmount = roundLedger(quantity.times(unitPrice));
        const taxAmount = roundLedger(netAmount.times(taxRate).dividedBy(100));
        return { description, quantity, unitPrice, taxRate, netAmount, taxAmount };
      });
      netTotal = roundLedger(items.reduce((acc, i) => acc.plus(i.netAmount), new Decimal(0)));
      taxTotal = roundLedger(items.reduce((acc, i) => acc.plus(i.taxAmount), new Decimal(0)));
      grossTotal = roundLedger(netTotal.plus(taxTotal));

      const suppliedTotal = data.total !== undefined ? parseAmount(data.total, 'data.total') : null;
      if (suppliedTotal && suppliedTotal.minus(grossTotal).abs().gt('0.01')) {
        return {
          ok: false,
          error: `Declared total ${suppliedTotal.toFixed(2)} does not reconcile with items total ${grossTotal.toFixed(2)}`,
        };
      }
      const suppliedNet = data.subtotal !== undefined ? parseAmount(data.subtotal, 'data.subtotal') : null;
      if (suppliedNet && suppliedNet.minus(netTotal).abs().gt('0.01')) {
        return {
          ok: false,
          error: `Declared subtotal ${suppliedNet.toFixed(2)} does not reconcile with items net ${netTotal.toFixed(2)}`,
        };
      }
      const suppliedTax = data.taxTotal !== undefined ? parseAmount(data.taxTotal, 'data.taxTotal') : null;
      if (suppliedTax && suppliedTax.minus(taxTotal).abs().gt('0.01')) {
        return {
          ok: false,
          error: `Declared taxTotal ${suppliedTax.toFixed(2)} does not reconcile with items tax ${taxTotal.toFixed(2)}`,
        };
      }
    } else {
      // Aggregate-only payload: require net and tax (or total with zero tax assumption disallowed).
      const subtotal = data.subtotal !== undefined ? parseAmount(data.subtotal, 'data.subtotal') : null;
      const tax = data.taxTotal !== undefined ? parseAmount(data.taxTotal, 'data.taxTotal') : null;
      const total = data.total !== undefined ? parseAmount(data.total, 'data.total') : null;
      if (subtotal === null || tax === null) {
        return { ok: false, error: 'Provide items[] or both subtotal and taxTotal' };
      }
      netTotal = subtotal;
      taxTotal = tax;
      grossTotal = roundLedger(subtotal.plus(tax));
      if (grossTotal.lte(0)) return { ok: false, error: 'Sale total must be greater than zero' };
      if (total && total.minus(grossTotal).abs().gt('0.01')) {
        return {
          ok: false,
          error: `Declared total ${total.toFixed(2)} does not equal subtotal + taxTotal (${grossTotal.toFixed(2)})`,
        };
      }
    }

    if (grossTotal.lte(0)) return { ok: false, error: 'Sale total must be greater than zero' };

    let originalSaleId: string | undefined;
    let reason: string | undefined;
    if (type === 'sale.refunded') {
      if (typeof data.originalSaleId !== 'string' || !data.originalSaleId.trim()) {
        return { ok: false, error: 'sale.refunded requires data.originalSaleId' };
      }
      originalSaleId = data.originalSaleId.trim();
      reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 300) : undefined;
    }

    return {
      ok: true,
      value: {
        eventId: eventId.trim(),
        type: type as NexaPosEventType,
        occurredAt,
        saleId: saleId.trim(),
        currency,
        paymentMethod,
        reference,
        netTotal,
        taxTotal,
        grossTotal,
        items,
        originalSaleId,
        reason,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid payload' };
  }
}

export interface NexaPosPostingMapping {
  /** Account that receives the cash/bank/mobile-money/card debit, per payment method. */
  paymentAccounts: Partial<Record<NexaPosSale['paymentMethod'], string>>;
  /** Default income account credited with net sales. */
  revenueAccountId: string;
  /** VAT/tax payable account credited with collected tax. */
  taxAccountId: string;
  /** Required only when a sale carries tax; optional otherwise. */
}

export interface JournalDraft {
  date: Date;
  description: string;
  reference: string;
  currency: string;
  lines: Array<{ accountId: string; description: string; debit: string; credit: string }>;
}

export type DraftResult = { ok: true; draft: JournalDraft } | { ok: false; error: string };

/**
 * Convert a validated nexaPOS sale/refund event into draft double-entry lines
 * in the business's chart of accounts. Never posts — the API layer routes the
 * draft through policy/approval and period checks.
 */
export function buildNexaPosJournalDraft(
  sale: NexaPosSale,
  mapping: NexaPosPostingMapping,
  exchangeRate: DecimalInput = 1,
): DraftResult {
  const rate = dec(exchangeRate);
  if (rate.lte(0)) return { ok: false, error: 'Exchange rate must be greater than zero' };
  const paymentAccountId = mapping.paymentAccounts[sale.paymentMethod];
  if (!paymentAccountId) {
    return { ok: false, error: `No account mapping for payment method ${sale.paymentMethod}` };
  }
  if (!mapping.revenueAccountId) return { ok: false, error: 'Revenue account mapping is required' };
  if (!sale.taxTotal.isZero() && !mapping.taxAccountId) {
    return { ok: false, error: 'Tax account mapping is required for sales carrying tax' };
  }

  const money = (d: Decimal) => roundLedger(d).toFixed(4);
  const label = sale.type === 'sale.refunded' ? `nexaPOS refund ${sale.saleId}` : `nexaPOS sale ${sale.saleId}`;
  const description =
    sale.type === 'sale.refunded'
      ? `${label}${sale.reason ? ` — ${sale.reason}` : ''}`
      : `${label}${sale.reference ? ` (${sale.reference})` : ''}`;
  const lines: JournalDraft['lines'] = [];

  if (sale.type === 'sale.completed') {
    lines.push({ accountId: paymentAccountId, description: `${label} — ${sale.paymentMethod}`, debit: money(sale.grossTotal), credit: '0.0000' });
    if (sale.netTotal.gt(0)) {
      lines.push({ accountId: mapping.revenueAccountId, description: `${label} — sales`, debit: '0.0000', credit: money(sale.netTotal) });
    }
    if (sale.taxTotal.gt(0)) {
      lines.push({ accountId: mapping.taxAccountId, description: `${label} — output tax`, debit: '0.0000', credit: money(sale.taxTotal) });
    }
  } else {
    if (sale.netTotal.gt(0)) {
      lines.push({ accountId: mapping.revenueAccountId, description: `${label} — sales reversal`, debit: money(sale.netTotal), credit: '0.0000' });
    }
    if (sale.taxTotal.gt(0)) {
      lines.push({ accountId: mapping.taxAccountId, description: `${label} — output tax reversal`, debit: money(sale.taxTotal), credit: '0.0000' });
    }
    lines.push({ accountId: paymentAccountId, description: `${label} — refund (${sale.paymentMethod})`, debit: '0.0000', credit: money(sale.grossTotal) });
  }

  const reference = sale.type === 'sale.refunded' ? `NEXAPOS-REFUND-${sale.saleId}` : `NEXAPOS-${sale.saleId}`;
  return {
    ok: true,
    draft: {
      date: sale.occurredAt,
      description,
      reference,
      currency: sale.currency,
      lines,
    },
  };
}
