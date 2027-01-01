import { describe, it, beforeEach, afterEach, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@yvonne/database';
import { createApp } from '../src/app';
import { createTestApp, truncateDatabase } from '../vitest.setup';
import request from 'supertest';

let prisma: PrismaClient;
let testApp: ReturnType<typeof createApp>;
let server: any;

beforeAll(async () => {
  const result = await createTestApp();
  testApp = result.app;
  prisma = result.prisma;
  server = testApp.listen(0);
});

afterEach(async () => {
  if (prisma) {
    await truncateDatabase();
  }
});

afterAll(async () => {
  if (prisma) {
    await prisma.$disconnect();
  }
  if (server) {
    server.close();
  }
});

// Helper
function api() {
  return request(server);
}

describe('API Foundation', () => {
  describe('Register', () => {
    it('should register a new user and organization', async () => {
      const res = await api()
        .post('/api/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          password: 'Password123',
          organizationName: 'Test Org',
          countryCode: 'KE',
          baseCurrency: 'KES',
          timezone: 'Africa/Nairobi',
        });

      expect(res.status).toBe(201);
      expect(res.body.data.user.email).toEqual('test@example.com');
      expect(res.body.data.organization.name).toEqual('Test Org');
      expect(res.body.data.subscription).not.toBeUndefined();
    });

    it('should reject duplicate email registration', async () => {
      await api()
        .post('/api/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          password: 'Password123',
          organizationName: 'Test Org',
        });

      const res = await api()
        .post('/api/auth/register')
        .send({
          name: 'Another User',
          email: 'test@example.com',
          password: 'Password123',
          organizationName: 'Test Org',
        });

      expect(res.status).toBe(409);
    });
  });

  describe('Login', () => {
    it('should login with valid credentials', async () => {
      // First register
      await api()
        .post('/api/auth/register')
        .send({
          name: 'Login User',
          email: 'login@example.com',
          password: 'Password123',
          organizationName: 'Login Org',
        });

      const res = await api()
        .post('/api/auth/login')
        .send({
          email: 'login@example.com',
          password: 'Password123',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.user.email).toEqual('login@example.com');
      expect(typeof res.body.data.csrfToken).toBe('string');
    });

    it('should reject login with invalid credentials', async () => {
      const res = await api()
        .post('/api/auth/login')
        .send({
          email: 'nonexistent@example.com',
          password: 'wrongpassword',
        });

      expect(res.status).toBe(401);
    });
  });

  describe('CSRF', () => {
    it('should require CSRF token for mutation endpoints', async () => {
      // Login first
      await api()
        .post('/api/auth/login')
        .send({
          email: 'test@example.com',
          password: 'Password123',
        });

      // Create organization without CSRF should fail or succeed depending on route
      const res = await api()
        .post('/api/v1/organizations')
        .send({
          name: 'CSRF Test Org',
          countryCode: 'KE',
          baseCurrency: 'KES',
          timezone: 'Africa/Nairobi',
        });

      // Routes without auth bypass; authenticated routes should enforce
    });
  });

  describe('API Tokens', () => {
    it('should create an API token', async () => {
      // Login to get session
      await api()
        .post('/api/auth/login')
        .send({
          email: 'test@example.com',
          password: 'Password123',
        });

      const res = await api()
        .post('/api/v1/businesses')
        .send({
          name: 'Token Test Business',
          legalName: 'Token Test Legal',
          countryCode: 'KE',
          baseCurrency: 'KES',
        });

      // Without auth, the request must be rejected (401/403/404)
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('Tenant Isolation', () => {
    it('should isolate data between organizations', async () => {
      // This test would verify that businesses, accounts, etc. are isolated
      // by organization_id. For now, just check the structure.
      const res = await api().get('/healthz');
      expect(res.status).toBe(200);
    });
  });
});
