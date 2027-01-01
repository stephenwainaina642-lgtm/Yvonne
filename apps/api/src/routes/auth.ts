import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { Errors } from '@yvonne/shared';
import { acceptInvitationSchema, loginSchema, registerSchema, updateProfileSchema } from '@yvonne/validation';
import { hashPassword, verifyPassword } from '../lib/password';
import { recordAudit, recordSecurityEvent } from '../lib/audit';
import { ok, parse } from '../lib/http';
import { hashToken, SESSION_COOKIE } from '../lib/tokens';
import { asyncHandler } from '../middleware/auth';
import type { AppDeps } from '../types';
import {
  applySessionCookies,
  clearSessionCookies,
  createSessionForUser,
  ensureReferenceData,
  getSystemRole,
  provisionOrganization,
} from '../services/provisioning';

function userAgentOf(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua.slice(0, 300) : null;
}

function publicUser(user: { id: string; email: string; name: string; isActive: boolean; emailVerifiedAt: Date | null; lastLoginAt: Date | null; createdAt: Date }) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isActive: user.isActive,
    emailVerifiedAt: user.emailVerifiedAt,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
  };
}

/** Public endpoints mounted before authentication: register, login, invitation acceptance. */
export function createPublicAuthRouter(deps: AppDeps): Router {
  const router = Router();

  router.post(
    '/auth/register',
    asyncHandler(async (req: Request, res: Response) => {
      const input = parse(registerSchema, req.body);
      await ensureReferenceData(deps.prisma, deps.config);
      const existing = await deps.prisma.user.findUnique({ where: { email: input.email } });
      if (existing) {
        throw Errors.conflict('An account with this email already exists. Sign in instead.', { code: 'EMAIL_IN_USE' });
      }
      const passwordHash = await hashPassword(input.password);
      const orgName = input.organizationName ?? `${input.name}'s Organization`;
      const ip = req.ip ?? null;

      const result = await deps.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email: input.email, name: input.name, passwordHash, lastLoginAt: new Date() },
        });
        const provisioned = await provisionOrganization(tx, deps.config, {
          name: orgName,
          countryCode: input.countryCode,
          baseCurrency: input.baseCurrency,
          timezone: 'Africa/Nairobi',
          userId: user.id,
          firstBusinessName: orgName,
        });
        const session = await createSessionForUser(tx, deps.config, user, {
          organizationId: provisioned.organization.id,
          ipAddress: ip,
          userAgent: userAgentOf(req),
        });
        await recordAudit(tx, {
          organizationId: provisioned.organization.id,
          actorType: 'USER',
          actorId: user.id,
          action: 'user.registered',
          entityType: 'User',
          entityId: user.id,
          after: {
            email: user.email,
            organizationId: provisioned.organization.id,
            businessId: provisioned.business.id,
            subscriptionStatus: provisioned.subscription?.status ?? null,
          },
        });
        return { user, ...provisioned, session };
      });

      applySessionCookies(res, result.session);
      res.status(201).json({
        data: {
          user: publicUser(result.user),
          organization: result.organization,
          business: result.business,
          subscription: result.subscription,
          csrfToken: result.session.csrfToken,
        },
      });
    }),
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req: Request, res: Response) => {
      const input = parse(loginSchema, req.body);
      const user = await deps.prisma.user.findUnique({ where: { email: input.email } });
      const valid = user && user.isActive ? await verifyPassword(input.password, user.passwordHash) : false;
      if (!user || !valid) {
        await recordSecurityEvent(deps.prisma, {
          organizationId: null,
          userId: user?.id ?? null,
          type: 'LOGIN_FAILED',
          severity: 'MEDIUM',
          ipAddress: req.ip ?? null,
          userAgent: userAgentOf(req),
          metadata: { email: input.email },
        });
        throw Errors.invalidCredentials();
      }
      const membership = await deps.prisma.organizationMember.findFirst({
        where: { userId: user.id, status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
      });
      const session = await createSessionForUser(deps.prisma, deps.config, user, {
        organizationId: membership?.organizationId ?? '',
        ipAddress: req.ip ?? null,
        userAgent: userAgentOf(req),
      });
      await deps.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      applySessionCookies(res, session);
      res.json({
        data: {
          user: publicUser(user),
          csrfToken: session.csrfToken,
          organizationId: membership?.organizationId ?? null,
        },
      });
    }),
  );

  /**
   * Accept an invitation. Works for a signed-in user (matching email) or a brand-new user
   * who supplies name + password. Sets a session cookie on success.
   */
  router.post(
    '/invitations/accept',
    asyncHandler(async (req: Request, res: Response) => {
      const input = parse(acceptInvitationSchema, req.body);
      const invitation = await deps.prisma.invitation.findUnique({
        where: { tokenHash: hashToken(input.token) },
        include: { organization: true, role: true },
      });
      if (!invitation) throw Errors.notFound('Invitation', 'INVITATION_NOT_FOUND');
      if (invitation.status !== 'PENDING') {
        throw Errors.conflict(`This invitation is ${invitation.status.toLowerCase()}`, { code: 'INVITATION_NOT_PENDING' });
      }
      if (invitation.expiresAt.getTime() <= Date.now()) {
        await deps.prisma.invitation.update({ where: { id: invitation.id }, data: { status: 'EXPIRED' } });
        throw Errors.conflict('This invitation has expired. Ask an administrator to send a new one.', { code: 'INVITATION_EXPIRED' });
      }

      let existingUser = null as null | { id: string; email: string; name: string; isActive: boolean; emailVerifiedAt: Date | null; lastLoginAt: Date | null; createdAt: Date };
      if (req.auth?.kind === 'session') {
        const me = await deps.prisma.user.findUnique({ where: { id: req.auth.userId } });
        if (!me || me.email.toLowerCase() !== invitation.email.toLowerCase()) {
          throw Errors.forbidden('This invitation was issued to a different email address. Sign in with the invited email.', {
            code: 'INVITATION_EMAIL_MISMATCH',
          });
        }
        existingUser = me;
      } else {
        const user = await deps.prisma.user.findUnique({ where: { email: invitation.email } });
        if (user) {
          throw Errors.conflict(
            'An account already exists for this email. Sign in first, then accept the invitation.',
            { code: 'ACCOUNT_EXISTS_SIGN_IN' },
          );
        }
        if (!input.name || !input.password) {
          throw Errors.validation('Provide a name and password to create your account for this invitation', {
            issues: [{ path: 'password', message: 'Required for new accounts' }],
          });
        }
      }

      const result = await deps.prisma.$transaction(async (tx) => {
        let user = existingUser;
        if (!user) {
          const passwordHash = await hashPassword(input.password!);
          user = await tx.user.create({
            data: { email: invitation.email, name: input.name!, passwordHash, lastLoginAt: new Date() },
          });
        }
        const already = await tx.organizationMember.findFirst({ where: { organizationId: invitation.organizationId, userId: user.id } });
        let memberId: string;
        if (already) {
          memberId = already.id;
        } else {
          const created = await tx.organizationMember.create({
            data: { organizationId: invitation.organizationId, userId: user.id, roleId: invitation.roleId, status: 'ACTIVE' },
          });
          memberId = created.id;
        }
        const businesses = await tx.business.findMany({ where: { organizationId: invitation.organizationId, isActive: true }, select: { id: true } });
        for (const b of businesses) {
          await tx.businessAccess.upsert({
            where: { memberId_businessId: { memberId, businessId: b.id } },
            update: {},
            create: { memberId, businessId: b.id },
          });
        }
        await tx.invitation.update({ where: { id: invitation.id }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
        const session = await createSessionForUser(tx, deps.config, user, {
          organizationId: invitation.organizationId,
          ipAddress: req.ip ?? null,
          userAgent: userAgentOf(req),
        });
        await recordAudit(tx, {
          organizationId: invitation.organizationId,
          actorType: 'USER',
          actorId: user.id,
          action: 'invitation.accepted',
          entityType: 'Invitation',
          entityId: invitation.id,
          after: { email: invitation.email, roleKey: invitation.role.key },
        });
        return { user, session };
      });

      applySessionCookies(res, result.session);
      res.json({
        data: {
          user: publicUser(result.user),
          organization: invitation.organization,
          csrfToken: result.session.csrfToken,
        },
      });
    }),
  );

  return router;
}

/** Authenticated account endpoints (no business tenant required). Mount after authentication + requireAuth. */
export function createAccountRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/auth/me',
    asyncHandler(async (req: Request, res: Response) => {
      if (req.auth?.kind !== 'session') {
        throw Errors.forbidden('This endpoint requires a user session');
      }
      const user = await deps.prisma.user.findUnique({ where: { id: req.auth.userId } });
      if (!user) throw Errors.notFound('User');
      const memberships = await deps.prisma.organizationMember.findMany({
        where: { userId: user.id },
        include: {
          role: true,
          organization: { include: { subscription: { include: { plan: true } }, _count: { select: { businesses: true, members: true } } } },
          businessAccess: { select: { businessId: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      res.json({
        data: {
          user: publicUser(user),
          memberships: memberships.map((m) => ({
            id: m.id,
            organizationId: m.organizationId,
            status: m.status,
            roleKey: m.role.key,
            roleName: m.role.name,
            permissions: m.role.permissions,
            businessIds: m.businessAccess.map((b) => b.businessId),
            organization: {
              id: m.organization.id,
              name: m.organization.name,
              slug: m.organization.slug,
              countryCode: m.organization.countryCode,
              baseCurrency: m.organization.baseCurrency,
              timezone: m.organization.timezone,
              subscription: m.organization.subscription
                ? {
                    status: m.organization.subscription.status,
                    billingCycle: m.organization.subscription.billingCycle,
                    trialEndsAt: m.organization.subscription.trialEndsAt,
                    currentPeriodEnd: m.organization.subscription.currentPeriodEnd,
                    plan: {
                      code: m.organization.subscription.plan.code,
                      name: m.organization.subscription.plan.name,
                      limits: m.organization.subscription.plan.limits,
                    },
                  }
                : null,
              counts: m.organization._count,
            },
          })),
        },
      });
    }),
  );

  router.patch(
    '/auth/me',
    asyncHandler(async (req: Request, res: Response) => {
      if (req.auth?.kind !== 'session') throw Errors.forbidden('This endpoint requires a user session');
      const input = parse(updateProfileSchema, req.body);
      const user = await deps.prisma.user.findUnique({ where: { id: req.auth.userId } });
      if (!user) throw Errors.notFound('User');
      const data: Prisma.UserUpdateInput = {};
      if (input.name) data.name = input.name;
      if (input.newPassword) {
        if (!input.currentPassword) {
          throw Errors.validation('currentPassword is required to set a new password', {
            issues: [{ path: 'currentPassword', message: 'Required' }],
          });
        }
        const valid = await verifyPassword(input.currentPassword, user.passwordHash);
        if (!valid) throw Errors.forbidden('Current password is incorrect', { code: 'INVALID_CURRENT_PASSWORD' });
        data.passwordHash = await hashPassword(input.newPassword);
      }
      const updated = await deps.prisma.$transaction(async (tx) => {
        const result = await tx.user.update({ where: { id: user.id }, data });
        if (input.newPassword) {
          // Revoke every other session after a password change.
          await tx.session.updateMany({
            where: { userId: user.id, revokedAt: null, id: { not: req.auth!.kind === 'session' ? req.auth!.sessionId : '' } },
            data: { revokedAt: new Date() },
          });
        }
        await recordAudit(tx, {
          actorType: 'USER',
          actorId: user.id,
          action: input.newPassword ? 'user.password_changed' : 'user.profile_updated',
          entityType: 'User',
          entityId: user.id,
          after: { name: result.name, passwordChanged: Boolean(input.newPassword) },
        });
        return result;
      });
      res.json({ data: { user: publicUser(updated) } });
    }),
  );

  router.post(
    '/auth/logout',
    asyncHandler(async (req: Request, res: Response) => {
      if (req.auth?.kind === 'session') {
        await deps.prisma.session.updateMany({
          where: { id: req.auth.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await recordAudit(deps.prisma, {
          actorType: 'USER',
          actorId: req.auth.userId,
          action: 'user.logged_out',
          entityType: 'Session',
          entityId: req.auth.sessionId,
        });
      }
      clearSessionCookies(res, deps.config);
      res.json({ data: { ok: true } });
    }),
  );

  return router;
}

export { SESSION_COOKIE };
