import { describe, it, beforeAll, afterEach, afterAll, expect } from 'vitest';
import type { Server } from 'node:http';
import request from 'supertest';
import { createTestApp, truncateDatabase } from '../vitest.setup';

const OAUTH_ENV = {
  GOOGLE_CLIENT_ID: 'test-google-client-id',
  GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:4000/api/v1/communications/oauth/gmail/callback',
};

const mockedFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input.toString();
  if (url.startsWith('https://oauth2.googleapis.com/token')) {
    const body = new URLSearchParams(init?.body as string);
    expect(body.get('code')).toBe('test-auth-code');
    return new Response(
      JSON.stringify({ access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', expires_in: 3600, scope: 'mail' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/profile')) {
    return new Response(
      JSON.stringify({ emailAddress: 'owner@example.com', messagesTotal: 12 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  throw new Error(`Unexpected fetch URL in OAuth test: ${url}`);
}) as typeof fetch;

let prisma: Awaited<ReturnType<typeof createTestApp>>['prisma'];
let server: Server;

beforeAll(async () => {
  const created = await createTestApp({ config: { env: OAUTH_ENV }, fetchImpl: mockedFetch });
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

async function registerUser() {
  const agent = request.agent(server);
  const res = await agent.post('/api/auth/register').send({
    name: 'OAuth Owner',
    email: 'owner@example.com',
    password: 'Password123',
    organizationName: 'OAuth Org',
    countryCode: 'KE',
    baseCurrency: 'KES',
  });
  expect(res.status).toBe(201);
  return {
    agent,
    csrfToken: res.body.data.csrfToken as string,
    organizationId: res.body.data.organization.id as string,
  };
}

describe('Communications OAuth', () => {
  it('returns 503 when the provider is not configured', async () => {
    const { agent } = await registerUser();
    const res = await agent.get('/api/v1/communications/oauth/outlook/start');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('rejects an invalid OAuth state', async () => {
    const res = await request(server)
      .get('/api/v1/communications/oauth/gmail/callback')
      .query({ code: 'test-auth-code', state: 'forged.state' });
    expect(res.status).toBe(401);
  });

  it('starts Gmail OAuth and stores encrypted connected credentials on callback', async () => {
    const { agent, organizationId } = await registerUser();

    const start = await agent
      .get('/api/v1/communications/oauth/gmail/start');
    expect(start.status).toBe(200);
    const authorizationUrl = new URL(start.body.data.authorizationUrl);
    expect(authorizationUrl.hostname).toBe('accounts.google.com');
    expect(authorizationUrl.searchParams.get('client_id')).toBe('test-google-client-id');
    const state = authorizationUrl.searchParams.get('state');
    expect(state).toBeTruthy();

    const callback = await request(server)
      .get('/api/v1/communications/oauth/gmail/callback')
      .query({ code: 'test-auth-code', state });
    expect(callback.status).toBe(200);
    expect(callback.body.data.connected).toBe(true);
    expect(callback.body.data.provider).toBe('GMAIL');
    expect(callback.body.data.emailAddress).toBe('owner@example.com');

    const account = await prisma.emailAccount.findFirst({
      where: { organizationId, emailAddress: 'owner@example.com' },
    });
    expect(account?.status).toBe('CONNECTED');
    expect(account?.encryptedCredentials).toMatch(/^v1\./);
    expect(account?.encryptedCredentials).not.toContain('mock-access-token');
  });
});
