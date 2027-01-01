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

async function register() {
  const agent = request.agent(server);
  const res = await agent.post('/api/auth/register').send({
    name: 'Flow Owner',
    email: 'flow@example.com',
    password: 'Password123',
    organizationName: 'Flow Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return { agent, csrfToken: res.body.data.csrfToken as string, businessId: res.body.data.business.id as string };
}

describe('End-to-end accounting flow', () => {
  it('creates customer, issues invoice, records payment, and posts balanced journals', async () => {
    const { agent, csrfToken, businessId } = await register();

    const customer = await agent.post('/api/v1/sales/customers').set('x-csrf-token', csrfToken).send({ name: 'Acme Ltd', email: 'acme@example.com' });
    expect(customer.status).toBe(201);
    const customerId = customer.body.data.customer.id as string;

    const incomeAccount = await prisma.account.findFirst({ where: { businessId, type: 'INCOME' } });
    expect(incomeAccount).not.toBeNull();

    const invoice = await agent.post('/api/v1/sales/invoices').set('x-csrf-token', csrfToken).send({
      customerId,
      issueDate: '2027-01-05',
      dueDate: '2027-01-20',
      saveAsDraft: true,
      lines: [{ accountId: incomeAccount!.id, description: 'Consulting', quantity: '1', unitPrice: '1000', taxRate: '0' }],
    });
    expect(invoice.status).toBe(201);
    const invoiceId = invoice.body.data.invoice.id as string;

    const issued = await agent.post(`/api/v1/sales/invoices/${invoiceId}/issue`).set('x-csrf-token', csrfToken).send({});
    expect(issued.status).toBe(200);

    const payment = await agent.post(`/api/v1/sales/invoices/${invoiceId}/payments`).set('x-csrf-token', csrfToken).send({
      amount: '1000',
      date: '2027-01-06',
      method: 'BANK_TRANSFER',
    });
    expect(payment.status).toBe(201);

    const journals = await agent.get('/api/v1/businesses/journals');
    expect(journals.status).toBe(200);
    const list = (journals.body.data.journals ?? journals.body.data) as any[];
    expect(list.length).toBeGreaterThanOrEqual(1);
    // Invariant: every listed journal should be balanced (totalDebit == totalCredit)
    for (const j of list) {
      expect(String(j.totalDebit)).toBe(String(j.totalCredit));
    }
  });
});
