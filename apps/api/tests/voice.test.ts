import { describe, it, beforeAll, afterEach, afterAll, expect } from 'vitest';
import type { Server } from 'node:http';
import request from 'supertest';
import { createTestApp, truncateDatabase } from '../vitest.setup';

let prisma: Awaited<ReturnType<typeof createTestApp>>['prisma'];
let server: Server;

beforeAll(async () => {
  const created = await createTestApp({
    config: {
      voice: {
        openaiApiKey: '',
        sessionsUrl: 'https://api.openai.com/v1/realtime/sessions',
        model: 'gpt-realtime',
        defaultVoice: 'marin',
        fallbackEnabled: true,
      },
    },
  });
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
    name: 'Voice Owner',
    email: 'voice@example.com',
    password: 'Password123',
    organizationName: 'Voice Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return { agent, csrfToken: res.body.data.csrfToken as string };
}

describe('Voice API', () => {
  it('exposes enabled languages and voice tools', async () => {
    const { agent } = await registerAgent();
    const res = await agent.get('/api/v1/voice/tools');
    expect(res.status).toBe(200);
    expect(res.body.data.tools).toContain('get_financial_summary');
    expect(
      res.body.data.languages
        .filter((l: { enabled: boolean }) => l.enabled)
        .map((l: { code: string }) => l.code),
    ).toEqual(['en', 'sw']);
    expect(res.body.data.realtimeConfigured).toBe(false);
  });

  it('returns 503 for realtime session when no API key is configured', async () => {
    const { agent, csrfToken } = await registerAgent();
    const res = await agent
      .post('/api/v1/voice/realtime-session')
      .set('x-csrf-token', csrfToken)
      .send({ language: 'en' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('rejects cookie-authenticated voice mutations without CSRF token', async () => {
    const { agent } = await registerAgent();
    const res = await agent.post('/api/v1/voice/tool-call').send({ toolName: 'get_financial_summary', args: {} });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('executes a read-only voice tool through the permission gate', async () => {
    const { agent, csrfToken } = await registerAgent();
    const res = await agent
      .post('/api/v1/voice/tool-call')
      .set('x-csrf-token', csrfToken)
      .send({ toolName: 'get_financial_summary', args: {} });
    expect(res.status).toBe(200);
    expect(res.body.data.toolName).toBe('get_financial_summary');
    expect(res.body.data.result.ok).toBe(true);
  });
});
