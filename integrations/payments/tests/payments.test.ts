import { describe, expect, it } from 'vitest';
import { createStripeCheckoutSession, isStripeConfigured, toMinorUnits } from '../src/index';

describe('@yvonne/integration-payments', () => {
  it('detects configuration and converts amounts to minor units', () => {
    expect(isStripeConfigured({})).toBe(false);
    expect(isStripeConfigured({ STRIPE_SECRET_KEY: 'sk_test' })).toBe(true);
    expect(toMinorUnits('29.99', 'USD')).toBe(2999);
    expect(toMinorUnits('1000', 'JPY')).toBe(1000);
    expect(toMinorUnits('abc', 'USD')).toBe(0);
  });

  it('creates a Stripe Checkout session over REST', async () => {
    let capturedUrl = '';
    let capturedBody = '';
    let capturedAuth = '';
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body ?? '');
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(JSON.stringify({ id: 'cs_test_123', url: 'https://checkout.stripe.com/c/pay/cs_test_123' }), { status: 200 });
    }) as typeof fetch;
    const session = await createStripeCheckoutSession({
      secretKey: 'sk_test_abc',
      amountMinorUnits: 2999,
      currency: 'USD',
      planName: 'Professional',
      planCode: 'professional',
      organizationId: 'org_1',
      customerEmail: 'owner@example.com',
      successUrl: 'http://localhost:3000/settings/billing?status=success',
      cancelUrl: 'http://localhost:3000/settings/billing?status=cancelled',
      billingCycle: 'MONTHLY',
      fetchImpl: fakeFetch,
    });
    expect(session.id).toBe('cs_test_123');
    expect(capturedUrl).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(capturedAuth).toBe('Bearer sk_test_abc');
    const params = new URLSearchParams(capturedBody);
    expect(params.get('mode')).toBe('payment');
    expect(params.get('line_items[0][price_data][unit_amount]')).toBe('2999');
    expect(params.get('metadata[organizationId]')).toBe('org_1');
    expect(params.get('metadata[planCode]')).toBe('professional');
  });

  it('surfaces Stripe API errors', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })) as typeof fetch;
    await expect(
      createStripeCheckoutSession({
        secretKey: 'bad',
        amountMinorUnits: 100,
        currency: 'USD',
        planName: 'Starter',
        planCode: 'starter',
        organizationId: 'org_1',
        successUrl: 'http://localhost/s',
        cancelUrl: 'http://localhost/c',
        billingCycle: 'MONTHLY',
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/Invalid API Key/);
  });
});
