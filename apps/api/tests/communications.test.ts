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
    name: 'Comms Owner',
    email: 'comms@example.com',
    password: 'Password123',
    organizationName: 'Comms Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return { agent, csrfToken: res.body.data.csrfToken as string, organizationId: res.body.data.organization.id as string };
}

describe('Communications API', () => {
  it('creates, lists, and classifies drafts/messages', async () => {
    const { agent, csrfToken, organizationId } = await registerAgent();
    const account = await prisma.emailAccount.create({
      data: {
        organizationId,
        provider: 'GMAIL',
        emailAddress: 'owner@example.com',
        status: 'CONNECTED',
      },
    });

    const created = await agent
      .post('/api/v1/communications/drafts')
      .set('x-csrf-token', csrfToken)
      .send({
        emailAccountId: account.id,
        toAddresses: ['supplier@example.com'],
        subject: 'Invoice INV-001 due',
        bodyText: 'Please see attached invoice amount due.',
      });
    expect(created.status).toBe(201);
    const draftId = created.body.data.draft.id as string;

    const list = await agent.get('/api/v1/communications/drafts');
    expect(list.status).toBe(200);
    expect(list.body.data.some((d: { id: string }) => d.id === draftId)).toBe(true);

    const classified = await agent
      .post(`/api/v1/communications/messages/${draftId}/classify`)
      .set('x-csrf-token', csrfToken)
      .send({});
    expect(classified.status).toBe(200);
    expect(classified.body.data.message.classification).toBe('INVOICE');
  });

  it('rejects sync when no credentials are stored', async () => {
    const { agent, csrfToken, organizationId } = await registerAgent();
    const account = await prisma.emailAccount.create({
      data: {
        organizationId,
        provider: 'GMAIL',
        emailAddress: 'owner2@example.com',
        status: 'CONNECTED',
      },
    });

    const res = await agent
      .post(`/api/v1/communications/email-accounts/${account.id}/sync`)
      .set('x-csrf-token', csrfToken)
      .send({});
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('NOT_CONFIGURED');
  });
});
