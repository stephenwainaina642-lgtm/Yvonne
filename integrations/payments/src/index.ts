export interface StripeCheckoutParams {
  secretKey: string;
  amountMinorUnits: number;
  currency: string;
  planName: string;
  planCode: string;
  organizationId: string;
  customerEmail?: string;
  successUrl: string;
  cancelUrl: string;
  billingCycle: 'MONTHLY' | 'YEARLY';
  fetchImpl?: typeof fetch;
}

export interface StripeCheckoutSession {
  id: string;
  url: string;
}

/**
 * Create a Stripe Checkout session over the REST API (no SDK dependency).
 * Amounts are integer minor units (e.g. cents). Requires a configured Stripe
 * secret key; callers must treat absence of configuration as NOT_CONFIGURED.
 */
export async function createStripeCheckoutSession(params: StripeCheckoutParams): Promise<StripeCheckoutSession> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (!Number.isInteger(params.amountMinorUnits) || params.amountMinorUnits <= 0) {
    throw new Error('Checkout amount must be a positive integer in minor units');
  }
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', params.successUrl);
  form.set('cancel_url', params.cancelUrl);
  form.set('client_reference_id', params.organizationId);
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', params.currency.toLowerCase());
  form.set('line_items[0][price_data][unit_amount]', String(params.amountMinorUnits));
  form.set('line_items[0][price_data][product_data][name]', `Yvonne AI — ${params.planName} (${params.billingCycle.toLowerCase()})`);
  form.set('metadata[organizationId]', params.organizationId);
  form.set('metadata[planCode]', params.planCode);
  form.set('metadata[billingCycle]', params.billingCycle);
  if (params.customerEmail) form.set('customer_email', params.customerEmail);

  const res = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data.id || !data.url) {
    throw new Error(`Stripe checkout creation failed (${res.status}): ${data.error?.message ?? 'unknown error'}`);
  }
  return { id: data.id, url: data.url };
}

export function isStripeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.STRIPE_SECRET_KEY);
}

export function toMinorUnits(amount: string, currency: string): number {
  // Zero-decimal currencies are uncommon; default to 2 decimal places.
  const zeroDecimal = new Set(['JPY', 'KRW', 'VND', 'CLP']);
  const factor = zeroDecimal.has(currency.toUpperCase()) ? 1 : 100;
  const value = Math.round(Number(amount) * factor);
  return Number.isFinite(value) ? value : 0;
}
