/**
 * Vitest setup for API tests.
 * Sets up the test database, seeds system roles and subscription plans,
 * and creates a helper to create a test app instance.
 */
import { PrismaClient } from '@yvonne/database';
import { createApp } from './src/app';
import { ensureSystemRoles, ensureSubscriptionPlans } from '@yvonne/database';
import { ROLE_DEFINITIONS } from '@yvonne/permissions';
import dotenv from 'dotenv';

dotenv.config({ path: '.env.test' });

let prisma: PrismaClient | null = null;

/**
 * Creates a fresh app instance with test database and seeded reference data.
 */
export async function createTestApp(options?: { config?: Record<string, unknown>; fetchImpl?: typeof fetch }) {
  // Use test database URL
  const databaseUrl =
    process.env.DATABASE_URL_TEST ??
    process.env.TEST_DATABASE_URL ??
    'postgresql://yvonne:yvonne_local_dev@127.0.0.1:5432/yvonne_test';

  prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  await prisma.$connect();

  // Ensure system roles and subscription plans exist
  await ensureSystemRoles(prisma, ROLE_DEFINITIONS.map((r) => ({ key: r.key, name: r.name, description: r.description, permissions: r.permissions })));
  await ensureSubscriptionPlans(prisma, { env: 'test' });

  // Create the app instance - we need config deps
  const deps = {
    prisma: prisma as any,
    config: {
      sessionTtlDays: 30,
      sessionJwtSecret: process.env.SESSION_JWT_SECRET ?? 'test-session-secret',
      encryptionKey: process.env.ENCRYPTION_KEY ?? 'test-encryption-key',
      corsOrigins: ['http://localhost:3000'],
      cookieSecure: false,
      cookieDomain: null,
      rateLimits: {
        general: { windowMs: 900000, max: 100 },
        auth: { windowMs: 900000, max: 10 },
      },
      appUrl: 'http://localhost:3000',
      ...(options?.config ?? {}),
    },
    fetchImpl: options?.fetchImpl,
  };

  return { app: createApp(deps), prisma };
}

/**
 * Truncates all tables for test isolation.
 * Uses Prisma's $executeRaw with TRUNCATE via a transaction-friendly approach.
 */
export async function truncateDatabase() {
  if (!prisma) throw new Error('No test app initialized. Call createTestApp first.');

  // Get list of table names (exclude _prisma_migrations)
  const tables: Array<{ tablename: string }> = await prisma.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );

  if (tables.length > 0) {
    // Build a TRUNCATE statement
    const tableNames = tables.map((t) => `"${t.tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tableNames} RESTART IDENTITY CASCADE`);
  }
}

export default {};
