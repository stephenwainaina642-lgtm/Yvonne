import { describe, it, beforeAll, afterEach, afterAll, expect } from 'vitest';
import type { Server } from 'node:http';
import request from 'supertest';
import { createBusinessFoundation } from '@yvonne/database';
import { encryptSecret } from '@yvonne/email';
import { signWebhookPayload } from '@yvonne/integrations';
import { createTestApp, truncateDatabase } from '../vitest.setup';

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ?? 'test-encryption-key';
const WEBHOOK_SECRET = 'whsec_test_secret_for_webhook_tests_123456';

let prisma: Awaited<ReturnType<typeof createTestApp>>['prisma'];
let server: Server;

const saleEvent = {
  id: 'evt_nexapos_sale_001',
  type: 'sale.completed',
  createdAt: new Date().toISOString(),
  data: {
    saleId: 'SALE-001',
    currency: 'KES',
    paymentMethod: 'CASH',
    items: [
      { description: 'Coffee', quantity: 2, unitPrice: 100, taxRate: 16 },
    ],
  },
};

const envelope = {
  eventId: saleEvent.id,
  eventType: saleEvent.type,
  payload: saleEvent,
};

async function seedFixture() {
  const org = await prisma.organization.create({
    data: {
      name: 'Webhook Test Org',
      slug: `webhook-test-org-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      countryCode: 'KE',
      baseCurrency: 'KES',
      timezone: 'Africa/Nairobi',
    },
  });
  const business = await prisma.business.create({
    data: {
      organizationId: org.id,
      name: 'Webhook Test Business',
      countryCode: 'KE',
      baseCurrency: 'KES',
      timezone: 'Africa/Nairobi',
    },
  });
  await prisma.$transaction((tx) =>
    createBusinessFoundation(tx, {
      organizationId: org.id,
      businessId: business.id,
      name: business.name,
      countryCode: business.countryCode,
      baseCurrency: business.baseCurrency,
      fiscalYearStartMonth: 1,
    }),
  );
  const integration = await prisma.integration.create({
    data: {
      organizationId: org.id,
      businessId: business.id,
      provider: 'NEXAPOS',
      name: 'Test POS',
      status: 'CONNECTED',
      webhookSecretCiphertext: encryptSecret(WEBHOOK_SECRET, ENCRYPTION_KEY),
      webhookSecretPrefix: WEBHOOK_SECRET.slice(0, 6),
    },
  });
  return { org, business, integration };
}

beforeAll(async () => {
  const created = await createTestApp();
  prisma = created.prisma;
  server = created.app.listen(0);
});

afterEach(async () => {
  await truncateDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
  server.close();
});

describe('Webhook ingestion', () => {
  it('rejects requests with a missing or invalid signature', async () => {
    const { integration } = await seedFixture();
    const raw = JSON.stringify(envelope);

    const missing = await request(server)
      .post(`/api/webhooks/${integration.id}`)
      .set('Content-Type', 'application/json')
      .send(raw);
    expect(missing.status).toBe(401);

    const invalid = await request(server)
      .post(`/api/webhooks/${integration.id}`)
      .set('Content-Type', 'application/json')
      .set('x-yvonne-signature', signWebhookPayload('wrong-secret', raw))
      .send(raw);
    expect(invalid.status).toBe(401);
  });

  it('verifies a signed nexaPOS event, creates a balanced journal, and is idempotent', async () => {
    const { business, integration } = await seedFixture();
    const raw = JSON.stringify(envelope);
    const signature = signWebhookPayload(WEBHOOK_SECRET, raw);

    const first = await request(server)
      .post(`/api/webhooks/${integration.id}`)
      .set('Content-Type', 'application/json')
      .set('x-yvonne-signature', signature)
      .send(raw);

    expect(first.status).toBe(200);
    expect(first.body.data.duplicate).toBe(false);
    expect(first.body.data.status).toBe('PROCESSED');

    const journals = await prisma.journalEntry.findMany({
      where: { businessId: business.id, source: 'INTEGRATION' },
      include: { lines: true },
    });
    expect(journals).toHaveLength(1);
    const totalDebit = journals[0]!.lines.reduce((sum, l) => sum + Number(l.debit), 0);
    const totalCredit = journals[0]!.lines.reduce((sum, l) => sum + Number(l.credit), 0);
    expect(totalDebit).toBe(232);
    expect(totalCredit).toBe(232);

    const replay = await request(server)
      .post(`/api/webhooks/${integration.id}`)
      .set('Content-Type', 'application/json')
      .set('x-yvonne-signature', signature)
      .send(raw);

    expect(replay.status).toBe(200);
    expect(replay.body.data.duplicate).toBe(true);
    expect(await prisma.journalEntry.count({ where: { businessId: business.id, source: 'INTEGRATION' } })).toBe(1);
  });
});
