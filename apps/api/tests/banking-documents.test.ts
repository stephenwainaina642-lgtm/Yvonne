import { describe, it, beforeAll, afterEach, afterAll, expect } from 'vitest';
import type { Server } from 'node:http';
import request from 'supertest';
import { createTestApp, truncateDatabase } from '../vitest.setup';

let prisma: Awaited<ReturnType<typeof createTestApp>>['prisma'];
let server: Server;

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

async function registerAgent() {
  const agent = request.agent(server);
  const res = await agent.post('/api/auth/register').send({
    name: 'Ops Owner',
    email: 'ops@example.com',
    password: 'Password123',
    organizationName: 'Ops Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return { agent, csrfToken: res.body.data.csrfToken as string, businessId: res.body.data.business.id as string };
}

describe('Banking and documents APIs', () => {
  it('creates and lists a bank account', async () => {
    const { agent, csrfToken, businessId } = await registerAgent();
    const gl = await prisma.account.findFirst({ where: { businessId, type: 'ASSET' } });
    expect(gl).not.toBeNull();

    const created = await agent
      .post('/api/v1/banking/accounts')
      .set('x-csrf-token', csrfToken)
      .send({ name: 'Main', bankName: 'KCB', accountNumberMasked: '****1234', currency: 'KES', glAccountId: gl!.id, openingBalance: 0 });
    expect(created.status).toBe(201);

    const list = await agent.get('/api/v1/banking/accounts');
    expect(list.status).toBe(200);
    expect(list.body.data.some((a: any) => a.name === 'Main')).toBe(true);
  });

  it('uploads and lists a document', async () => {
    const { agent, csrfToken } = await registerAgent();
    const res = await agent
      .post('/api/v1/documents')
      .set('x-csrf-token', csrfToken)
      .field('type', 'RECEIPT')
      .attach('file', Buffer.from('hello'), { filename: 'receipt.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    expect(res.body.data.document.fileName).toBe('receipt.txt');

    const list = await agent.get('/api/v1/documents');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBe(1);
  });

  it('reviews a document and rejects extraction when no provider is configured', async () => {
    const { agent, csrfToken } = await registerAgent();
    const res = await agent
      .post('/api/v1/documents')
      .set('x-csrf-token', csrfToken)
      .field('type', 'RECEIPT')
      .attach('file', Buffer.from('hello'), { filename: 'receipt2.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    const id = res.body.data.document.id as string;

    const review = await agent.post(`/api/v1/documents/${id}/review`).set('x-csrf-token', csrfToken).send({ status: 'VERIFIED', reviewNotes: 'Looks good' });
    expect(review.status).toBe(200);
    expect(review.body.data.document.status).toBe('VERIFIED');

    const extract = await agent.post(`/api/v1/documents/${id}/extract`).set('x-csrf-token', csrfToken).send({});
    expect(extract.status).toBe(503);
    expect(extract.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('imports bank transactions idempotently by externalId', async () => {
    const { agent, csrfToken, businessId } = await registerAgent();
    const gl = await prisma.account.findFirst({ where: { businessId, type: 'ASSET' } });
    const acc = await agent.post('/api/v1/banking/accounts').set('x-csrf-token', csrfToken).send({ name: 'Main', bankName: 'KCB', accountNumberMasked: '****1234', currency: 'KES', glAccountId: gl!.id, openingBalance: 0 });
    expect(acc.status).toBe(201);
    const accountId = acc.body.data.account.id as string;

    const payload = { rows: [{ date: '2027-01-05', description: 'Deposit', amount: 500, externalId: 'ext-1' }] };
    const first = await agent.post(`/api/v1/banking/accounts/${accountId}/import`).set('x-csrf-token', csrfToken).send(payload);
    expect(first.status).toBe(201);
    expect(first.body.data.created).toBe(1);
    const second = await agent.post(`/api/v1/banking/accounts/${accountId}/import`).set('x-csrf-token', csrfToken).send(payload);
    expect(second.status).toBe(201);
    expect(second.body.data.created).toBe(0);
  });
});
