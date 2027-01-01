import { Decimal, dec, roundLedger } from '@yvonne/shared';
import {
  buildNexaPosJournalDraft,
  parseNexaPosSaleEvent,
  type DraftResult,
  type NexaPosPostingMapping,
} from '@yvonne/integrations';

export interface EcommerceOrder {
  externalId: string;
  provider: 'SHOPIFY' | 'WOOCOMMERCE';
  orderNumber: string;
  occurredAt: Date;
  currency: string;
  netTotal: Decimal;
  taxTotal: Decimal;
  grossTotal: Decimal;
  paymentMethod: 'CARD' | 'BANK_TRANSFER' | 'CASH' | 'OTHER';
  reference?: string;
}

export type EcommerceParseResult = { ok: true; order: EcommerceOrder } | { ok: false; error: string };

function money(value: unknown, field: string): Decimal {
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error(`${field} must be numeric`);
  const d = roundLedger(dec(value));
  if (d.isNegative()) throw new Error(`${field} cannot be negative`);
  return d;
}

function currency(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/i.test(value)) throw new Error('Invalid or missing currency');
  return value.toUpperCase();
}

/**
 * Normalize a Shopify order payload (webhook `orders/create` or REST order) into
 * a currency-checked order. Totals must reconcile: subtotal + tax = total.
 */
export function parseShopifyOrder(payload: unknown): EcommerceParseResult {
  try {
    if (typeof payload !== 'object' || payload === null) return { ok: false, error: 'Payload must be an object' };
    const p = payload as Record<string, unknown>;
    const id = p.id !== undefined ? String(p.id) : typeof p.admin_graphql_api_id === 'string' ? p.admin_graphql_api_id : '';
    if (!id) return { ok: false, error: 'Missing order id' };
    const cur = currency(p.currency);
    const netTotal = p.subtotal_price !== undefined ? money(p.subtotal_price, 'subtotal_price') : money(p.total_price, 'total_price');
    const taxTotal = p.total_tax !== undefined ? money(p.total_tax, 'total_tax') : dec(0);
    const grossTotal = money(p.total_price, 'total_price');
    if (netTotal.plus(taxTotal).minus(grossTotal).abs().gt('0.01')) {
      return { ok: false, error: 'Order totals do not reconcile: subtotal + tax ≠ total' };
    }
    const financial = typeof p.financial_status === 'string' ? p.financial_status.toLowerCase() : 'pending';
    if (financial !== 'paid' && financial !== 'partially_paid') {
      return { ok: false, error: `Order financial_status "${financial}" is not paid; no journal may be recorded yet` };
    }
    const gateway = typeof p.gateway === 'string' ? p.gateway.toLowerCase() : '';
    const paymentMethod: EcommerceOrder['paymentMethod'] = /manual|bank|cod/.test(gateway)
      ? 'BANK_TRANSFER'
      : gateway
        ? 'CARD'
        : 'OTHER';
    const dateRaw = typeof p.processed_at === 'string' ? p.processed_at : typeof p.created_at === 'string' ? p.created_at : '';
    const occurredAt = dateRaw ? new Date(dateRaw) : new Date();
    if (Number.isNaN(occurredAt.getTime())) return { ok: false, error: 'Invalid order timestamp' };
    return {
      ok: true,
      order: {
        externalId: id,
        provider: 'SHOPIFY',
        orderNumber: p.name ? String(p.name) : p.order_number ? String(p.order_number) : id,
        occurredAt,
        currency: cur,
        netTotal: roundLedger(netTotal),
        taxTotal: roundLedger(taxTotal),
        grossTotal: roundLedger(grossTotal),
        paymentMethod,
        reference: typeof p.name === 'string' ? p.name : undefined,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid order payload' };
  }
}

/** Build a journal draft for a paid e-commerce order using the nexaPOS mapping contract. */
export function buildEcommerceJournalDraft(
  order: EcommerceOrder,
  mapping: NexaPosPostingMapping,
  exchangeRate = '1',
): DraftResult {
  const eventPayload = {
    id: `${order.provider.toLowerCase()}:${order.externalId}`,
    type: 'sale.completed',
    createdAt: order.occurredAt.toISOString(),
    data: {
      saleId: `${order.provider.toLowerCase()}-${order.orderNumber}`,
      currency: order.currency,
      paymentMethod: order.paymentMethod,
      reference: order.reference,
      total: order.grossTotal.toFixed(4),
      subtotal: order.netTotal.toFixed(4),
      taxTotal: order.taxTotal.toFixed(4),
    },
  };
  const parsed = parseNexaPosSaleEvent(eventPayload);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return buildNexaPosJournalDraft(parsed.value, mapping, exchangeRate);
}
