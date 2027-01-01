import { randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient, type Role, type User } from '@yvonne/database';
import {
  createBusinessFoundation,
  ensureSubscriptionPlans,
  ensureSystemRoles,
} from '@yvonne/database';
import { ROLE_DEFINITIONS } from '@yvonne/permissions';
import { Errors, generateToken, slugify } from '@yvonne/shared';
import type { AppConfig } from '../config';
import { signSessionToken, CSRF_COOKIE, SESSION_COOKIE } from '../lib/tokens';
import { hashToken } from '../lib/tokens';

type Tx = Prisma.TransactionClient;

/** Make sure system roles and subscription plans exist. Idempotent and cheap after the first call. */
export async function ensureReferenceData(db: PrismaClient | Tx, config: AppConfig): Promise<void> {
  await ensureSystemRoles(
    db,
    ROLE_DEFINITIONS.map((r) => ({ key: r.key, name: r.name, description: r.description, permissions: r.permissions })),
  );
  await ensureSubscriptionPlans(db, config.env);
}

export async function getSystemRole(db: Tx | PrismaClient, key: string): Promise<Role> {
  const role = await db.role.findFirst({ where: { key, organizationId: null } });
  if (!role) throw Errors.unprocessable(`Role "${key}" is not available`, 'ROLE_NOT_FOUND');
  return role;
}

async function uniqueSlug(db: Pick<PrismaClient, 'organization'>, name: string): Promise<string> {
  const base = slugify(name).slice(0, 40) || 'org';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `${base}-${randomBytes(3).toString('hex')}`;
    const exists = await db.organization.findUnique({ where: { slug: candidate } });
    if (!exists) return candidate;
  }
  return `${base}-${randomBytes(6).toString('hex')}`;
}

export interface ProvisionOrganizationInput {
  name: string;
  countryCode: string;
  baseCurrency: string;
  timezone: string;
  userId: string;
  firstBusinessName?: string;
}

export interface ProvisionedOrganization {
  organization: Prisma.OrganizationGetPayload<object>;
  membership: Prisma.OrganizationMemberGetPayload<{ include: { role: true } }>;
  business: Prisma.BusinessGetPayload<object>;
  subscription: Prisma.SubscriptionGetPayload<{ include: { plan: true } }> | null;
}

/**
 * Create an organization, make the user its owner, provision the first business
 * with a full chart of accounts and start a 14-day Professional trial.
 */
export async function provisionOrganization(
  tx: Tx,
  config: AppConfig,
  input: ProvisionOrganizationInput,
): Promise<ProvisionedOrganization> {
  const ownerRole = await getSystemRole(tx, 'owner');
  const slug = await uniqueSlug(tx, input.name);
  const organization = await tx.organization.create({
    data: {
      name: input.name,
      slug,
      countryCode: input.countryCode,
      baseCurrency: input.baseCurrency,
      timezone: input.timezone,
      createdById: input.userId,
    },
  });
  const membership = await tx.organizationMember.create({
    data: { organizationId: organization.id, userId: input.userId, roleId: ownerRole.id, status: 'ACTIVE' },
    include: { role: true },
  });

  const business = await tx.business.create({
    data: {
      organizationId: organization.id,
      name: input.firstBusinessName ?? input.name,
      countryCode: input.countryCode,
      baseCurrency: input.baseCurrency,
      timezone: input.timezone,
      fiscalYearStartMonth: 1,
      createdById: input.userId,
    },
  });
  await createBusinessFoundation(tx, {
    organizationId: organization.id,
    businessId: business.id,
    name: business.name,
    countryCode: business.countryCode,
    baseCurrency: business.baseCurrency,
    fiscalYearStartMonth: business.fiscalYearStartMonth,
    createdById: input.userId,
  });

  const plan = await tx.subscriptionPlan.findFirst({
    where: { code: 'professional', isActive: true },
  }) ?? await tx.subscriptionPlan.findFirst({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
  let subscription: ProvisionedOrganization['subscription'] = null;
  if (plan) {
    const now = new Date();
    const trialEnds = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    subscription = await tx.subscription.create({
      data: {
        organizationId: organization.id,
        planId: plan.id,
        status: 'TRIALING',
        billingCycle: 'MONTHLY',
        trialEndsAt: trialEnds,
        currentPeriodStart: now,
        currentPeriodEnd: trialEnds,
      },
      include: { plan: true },
    });
  }
  return { organization, membership, business, subscription };
}

export async function createSessionForUser(
  tx: Tx | PrismaClient,
  config: AppConfig,
  user: Pick<User, 'id'>,
  meta: { organizationId: string; ipAddress?: string | null; userAgent?: string | null },
): Promise<{ token: string; sessionId: string; csrfToken: string; expiresAt: Date; cookieOptions: Record<string, unknown>; csrfCookieOptions: Record<string, unknown> }> {
  const csrfToken = generateToken(24);
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);
  const session = await tx.session.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(generateToken(32)), // replaced with the JWT hash below
      expiresAt,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    },
  });
  const jwt = await signSessionToken(
    { userId: user.id, sessionId: session.id, organizationId: meta.organizationId },
    config.sessionJwtSecret,
    `${config.sessionTtlDays}d`,
  );
  // Store the hash of the actual cookie token so revocation checks in
  // createAuthenticate can match it on every request.
  await tx.session.update({
    where: { id: session.id },
    data: { tokenHash: hashToken(jwt) },
  });
  const maxAge = config.sessionTtlDays * 24 * 60 * 60 * 1000;
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    path: '/',
    maxAge,
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  };
  const csrfCookieOptions = {
    httpOnly: false,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    path: '/',
    maxAge,
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  };
  return { token: jwt, sessionId: session.id, csrfToken, expiresAt, cookieOptions, csrfCookieOptions };
}

export function applySessionCookies(
  res: { cookie: (name: string, value: string, options: Record<string, unknown>) => unknown },
  session: { token: string; csrfToken: string; cookieOptions: Record<string, unknown>; csrfCookieOptions: Record<string, unknown> },
): void {
  res.cookie(SESSION_COOKIE, session.token, session.cookieOptions);
  res.cookie(CSRF_COOKIE, session.csrfToken, session.csrfCookieOptions);
}

export function clearSessionCookies(
  res: { clearCookie: (name: string, options: Record<string, unknown>) => unknown },
  config: AppConfig,
): void {
  const base = {
    path: '/',
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  };
  res.clearCookie(SESSION_COOKIE, { ...base, httpOnly: true, sameSite: 'lax', secure: config.cookieSecure });
  res.clearCookie(CSRF_COOKIE, { ...base, httpOnly: false, sameSite: 'lax', secure: config.cookieSecure });
}
