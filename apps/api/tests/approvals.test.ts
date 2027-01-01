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
    name: 'Approvals Owner',
    email: 'approvals@example.com',
    password: 'Password123',
    organizationName: 'Approvals Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return { agent, csrfToken: res.body.data.csrfToken as string, businessId: res.body.data.business.id as string };
}

describe('Approvals API', () => {
  it('lists policies and simulates a class-C decision', async () => {
    const { agent } = await registerAgent();
    const policies = await agent.get('/api/v1/approvals/policies');
    expect(policies.status).toBe(200);
    expect(Array.isArray(policies.body.data)).toBe(true);

    const sim = await agent.get('/api/v1/approvals/simulate?actionType=journal.post&amount=100');
    expect(sim.status).toBe(200);
    expect(['AUTO', 'REQUIRES_APPROVAL']).toContain(sim.body.data.decision);
  });

  it('creates and decides an approval request (self-approval blocked)', async () => {
    const { agent, csrfToken, businessId } = await registerAgent();

    // Create a draft journal so we have something to approve.
    const period = await prisma.accountingPeriod.findFirst({ where: { businessId } });
    expect(period).not.toBeNull();
    const accounts = await prisma.account.findMany({ where: { businessId }, take: 2 });
    const debit = accounts.find((a) => a.normalBalance === 'DEBIT') ?? accounts[0]!;
    const credit = accounts.find((a) => a.normalBalance === 'CREDIT' && a.id !== debit.id) ?? accounts[1]!;

    const journal = await agent
      .post('/api/v1/businesses/journals')
      .set('x-csrf-token', csrfToken)
      .send({
        date: '2027-01-15',
        description: 'Test journal',
        lines: [
          { accountId: debit.id, debit: 1000, credit: 0 },
          { accountId: credit.id, debit: 0, credit: 1000 },
        ],
      });
    expect(journal.status).toBe(201);
    const journalId = journal.body.data.journal.id as string;

    // Request posting (creates approval request when policy requires)
    const postRes = await agent
      .post(`/api/v1/businesses/journals/${journalId}/post`)
      .set('x-csrf-token', csrfToken)
      .send({});
    // Either auto-posted or requires approval depending on seeded policy.
    expect([200, 202]).toContain(postRes.status);

    if (postRes.status === 202) {
      const approvalId = (postRes.body.data.approvalRequest?.id ?? postRes.body.data.approvalRequestId) as string;
      expect(approvalId).toBeTruthy();

      const list = await agent.get('/api/v1/approvals?status=PENDING');
      expect(list.status).toBe(200);
      expect(list.body.data.some((a: { id: string }) => a.id === approvalId)).toBe(true);

      // Same user cannot self-approve.
      const decide = await agent
        .post(`/api/v1/approvals/${approvalId}/decide`)
        .set('x-csrf-token', csrfToken)
        .send({ decision: 'APPROVED' });
      expect(decide.status).toBe(403);
      expect(['FORBIDDEN', 'SELF_APPROVAL_FORBIDDEN']).toContain(decide.body.error.code);
    } else {
      // Auto-approved path: journal should be posted.
      expect(postRes.body.data.status).toBe('POSTED');
    }
  });
});
