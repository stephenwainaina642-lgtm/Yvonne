import { Router, type Request, type Response } from 'express';
import { Prisma } from '@yvonne/database';
import { hasPermission, ROLE_DEFINITIONS } from '@yvonne/permissions';
import { Errors, generateToken } from '@yvonne/shared';
import {
  createOrganizationSchema,
  inviteMemberSchema,
  updateMemberSchema,
  updateOrganizationSchema,
} from '@yvonne/validation';
import { recordAudit } from '../lib/audit';
import { ok, parse, pageMeta, skipTake } from '../lib/http';
import { hashToken } from '../lib/tokens';
import { asyncHandler } from '../middleware/auth';
import type { AppDeps } from '../types';
import {
  ensureReferenceData,
  getSystemRole,
  provisionOrganization,
} from '../services/provisioning';
import { requireOrgAccess, sessionOnly } from './org-helpers';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createOrganizationsRouter(deps: AppDeps): Router {
  const router = Router();

  router.post(
    '/organizations',
    asyncHandler(async (req: Request, res: Response) => {
      const input = parse(createOrganizationSchema, req.body);
      if (!req.auth || req.auth.kind !== 'session') throw Errors.forbidden('Creating an organization requires a user session');
      const authUserId = req.auth.userId;
      await ensureReferenceData(deps.prisma, deps.config);
      const result = await deps.prisma.$transaction(async (tx) => {
        const provisioned = await provisionOrganization(tx, deps.config, {
          name: input.name,
          countryCode: input.countryCode,
          baseCurrency: input.baseCurrency,
          timezone: input.timezone,
          userId: authUserId,
        });
        await recordAudit(tx, {
          organizationId: provisioned.organization.id,
          actorType: 'USER',
          actorId: authUserId,
          action: 'organization.created',
          entityType: 'Organization',
          entityId: provisioned.organization.id,
          after: { name: provisioned.organization.name, businessId: provisioned.business.id },
        });
        return provisioned;
      });
      res.status(201).json({
        data: {
          organization: result.organization,
          membership: { id: result.membership.id, roleKey: result.membership.role.key },
          business: result.business,
          subscription: result.subscription,
        },
      });
    }),
  );

  router.get(
    '/organizations',
    asyncHandler(async (req: Request, res: Response) => {
      if (req.auth?.kind === 'api_token') {
        const organization = await deps.prisma.organization.findUnique({ where: { id: req.auth.organizationId } });
        res.json({ data: { organizations: organization ? [organization] : [] } });
        return;
      }
      if (req.auth?.kind !== 'session') throw Errors.unauthorized();
      const memberships = await deps.prisma.organizationMember.findMany({
        where: { userId: req.auth.userId },
        include: { organization: { include: { _count: { select: { businesses: true, members: true } } } }, role: true },
        orderBy: { createdAt: 'asc' },
      });
      res.json({
        data: {
          organizations: memberships.map((m) => ({
            ...m.organization,
            membershipId: m.id,
            membershipStatus: m.status,
            roleKey: m.role.key,
            roleName: m.role.name,
          })),
        },
      });
    }),
  );

  router.get(
    '/organizations/:orgId',
    asyncHandler(async (req: Request, res: Response) => {
      const ctx = await requireOrgAccess(deps, req, String(req.params.orgId), 'organization:read');
      const [organization, subscription, counts] = await Promise.all([
        deps.prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } }),
        deps.prisma.subscription.findUnique({ where: { organizationId: ctx.organizationId }, include: { plan: true } }),
        deps.prisma.organization.findUniqueOrThrow({
          where: { id: ctx.organizationId },
          select: { _count: { select: { businesses: true, members: true, emailAccounts: true } } },
        }),
      ]);
      res.json({
        data: {
          organization,
          subscription,
          counts: counts._count,
          myRole: ctx.roleKey,
          myPermissions: ctx.grants,
        },
      });
    }),
  );

  router.patch(
    '/organizations/:orgId',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      const ctx = await requireOrgAccess(deps, req, orgId, 'organization:update');
      const input = parse(updateOrganizationSchema, req.body);
      const updated = await deps.prisma.$transaction(async (tx) => {
        const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
        const organization = await tx.organization.update({ where: { id: orgId }, data: input });
        await recordAudit(tx, {
          organizationId: orgId,
          actorType: ctx.actorType,
          actorId: ctx.actorId,
          action: 'organization.updated',
          entityType: 'Organization',
          entityId: orgId,
          before: { name: before.name, countryCode: before.countryCode, baseCurrency: before.baseCurrency, timezone: before.timezone },
          after: input,
        });
        return organization;
      });
      res.json({ data: { organization: updated } });
    }),
  );

  // ── Members ────────────────────────────────────────────────────────────────

  router.get(
    '/organizations/:orgId/members',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      await requireOrgAccess(deps, req, orgId, 'members:read');
      const members = await deps.prisma.organizationMember.findMany({
        where: { organizationId: orgId },
        include: {
          user: { select: { id: true, name: true, email: true, isActive: true, lastLoginAt: true, createdAt: true } },
          role: { select: { id: true, key: true, name: true } },
          businessAccess: { select: { businessId: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      res.json({
        data: {
          members: members.map((m) => ({
            id: m.id,
            userId: m.userId,
            name: m.user.name,
            email: m.user.email,
            userActive: m.user.isActive,
            lastLoginAt: m.user.lastLoginAt,
            roleKey: m.role.key,
            roleName: m.role.name,
            status: m.status,
            businessIds: m.businessAccess.map((b) => b.businessId),
            createdAt: m.createdAt,
          })),
        },
      });
    }),
  );

  router.patch(
    '/organizations/:orgId/members/:memberId',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      const memberId = String(req.params.memberId);
      const ctx = await requireOrgAccess(deps, req, orgId, 'members:manage');
      const input = parse(updateMemberSchema, req.body);
      const target = await deps.prisma.organizationMember.findFirst({
        where: { id: memberId, organizationId: orgId },
        include: { role: true },
      });
      if (!target) throw Errors.notFound('Member');

      if (input.roleKey) {
        if (input.roleKey === 'owner' && ctx.roleKey !== 'owner') {
          throw Errors.forbidden('Only an organization owner can grant the owner role', { code: 'OWNER_ROLE_REQUIRED' });
        }
        if (target.role.key === 'owner' && input.roleKey !== 'owner') {
          const owners = await deps.prisma.organizationMember.count({
            where: { organizationId: orgId, status: 'ACTIVE', role: { key: 'owner' } },
          });
          if (owners <= 1) throw Errors.conflict('The organization must keep at least one active owner', { code: 'LAST_OWNER' });
        }
      }
      if (input.status === 'SUSPENDED' && target.role.key === 'owner') {
        const owners = await deps.prisma.organizationMember.count({
          where: { organizationId: orgId, status: 'ACTIVE', role: { key: 'owner' }, id: { not: target.id } },
        });
        if (owners === 0) throw Errors.conflict('The organization must keep at least one active owner', { code: 'LAST_OWNER' });
      }
      if (input.businessIds) {
        const valid = await deps.prisma.business.findMany({
          where: { organizationId: orgId, id: { in: input.businessIds } },
          select: { id: true },
        });
        if (valid.length !== new Set(input.businessIds).size) {
          throw Errors.unprocessable('One or more businesses do not belong to this organization', 'INVALID_BUSINESS_IDS');
        }
      }

      const updated = await deps.prisma.$transaction(async (tx) => {
        const data: Prisma.OrganizationMemberUpdateInput = {};
        if (input.status) data.status = input.status;
        if (input.roleKey) {
          const role = await tx.role.findFirst({ where: { key: input.roleKey, organizationId: null } });
          if (!role) throw Errors.unprocessable(`Role "${input.roleKey}" does not exist`, 'ROLE_NOT_FOUND');
          data.role = { connect: { id: role.id } };
        }
        await tx.organizationMember.update({ where: { id: target.id }, data });
        if (input.businessIds) {
          await tx.businessAccess.deleteMany({ where: { memberId: target.id } });
          if (input.businessIds.length > 0) {
            await tx.businessAccess.createMany({
              data: input.businessIds.map((businessId) => ({ memberId: target.id, businessId })),
              skipDuplicates: true,
            });
          }
        }
        await recordAudit(tx, {
          organizationId: orgId,
          actorType: ctx.actorType,
          actorId: ctx.actorId,
          action: 'member.updated',
          entityType: 'OrganizationMember',
          entityId: target.id,
          before: { roleKey: target.role.key, status: target.status },
          after: input,
        });
        const fresh = await tx.organizationMember.findUniqueOrThrow({
          where: { id: target.id },
          include: { role: true, businessAccess: true },
        });
        return fresh;
      });
      res.json({
        data: {
          member: {
            id: updated.id,
            roleKey: updated.role.key,
            status: updated.status,
            businessIds: updated.businessAccess.map((b) => b.businessId),
          },
        },
      });
    }),
  );

  // ── Invitations ────────────────────────────────────────────────────────────

  router.get(
    '/organizations/:orgId/invitations',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      await requireOrgAccess(deps, req, orgId, 'members:read');
      const invitations = await deps.prisma.invitation.findMany({
        where: { organizationId: orgId },
        include: { role: { select: { key: true, name: true } }, invitedBy: { select: { name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({
        data: {
          invitations: invitations.map((i) => ({
            id: i.id,
            email: i.email,
            roleKey: i.role.key,
            roleName: i.role.name,
            status: i.status,
            expiresAt: i.expiresAt,
            acceptedAt: i.acceptedAt,
            createdAt: i.createdAt,
            invitedBy: i.invitedBy.name,
          })),
        },
      });
    }),
  );

  router.post(
    '/organizations/:orgId/invitations',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      const ctx = await requireOrgAccess(deps, req, orgId, 'members:invite');
      sessionOnly(ctx);
      const input = parse(inviteMemberSchema, req.body);
      if (input.roleKey === 'owner' && ctx.roleKey !== 'owner') {
        throw Errors.forbidden('Only an organization owner can invite another owner', { code: 'OWNER_ROLE_REQUIRED' });
      }
      const role = await deps.prisma.role.findFirst({ where: { key: input.roleKey, organizationId: null } });
      if (!role) {
        throw Errors.unprocessable(
          `Role "${input.roleKey}" does not exist. Available roles: ${ROLE_DEFINITIONS.map((r) => r.key).join(', ')}`,
          'ROLE_NOT_FOUND',
        );
      }
      const existingUser = await deps.prisma.user.findUnique({ where: { email: input.email } });
      if (existingUser) {
        const existingMember = await deps.prisma.organizationMember.findFirst({
          where: { organizationId: orgId, userId: existingUser.id },
        });
        if (existingMember) throw Errors.conflict('This person is already a member of the organization', { code: 'ALREADY_MEMBER' });
      }
      const pending = await deps.prisma.invitation.findFirst({
        where: { organizationId: orgId, email: input.email, status: 'PENDING', expiresAt: { gt: new Date() } },
      });
      if (pending) throw Errors.conflict('An active invitation already exists for this email', { code: 'INVITATION_PENDING' });

      const rawToken = generateToken(32);
      const invitation = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.invitation.create({
          data: {
            organizationId: orgId,
            email: input.email,
            roleId: role.id,
            invitedById: ctx.userId!,
            tokenHash: hashToken(rawToken),
            status: 'PENDING',
            expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          },
        });
        await recordAudit(tx, {
          organizationId: orgId,
          actorType: 'USER',
          actorId: ctx.userId,
          action: 'invitation.created',
          entityType: 'Invitation',
          entityId: created.id,
          after: { email: input.email, roleKey: input.roleKey, expiresAt: created.expiresAt },
        });
        return created;
      });
      res.status(201).json({
        data: {
          invitation: {
            id: invitation.id,
            email: invitation.email,
            roleKey: input.roleKey,
            status: invitation.status,
            expiresAt: invitation.expiresAt,
          },
          // Returned once because no transactional email provider is wired in this deployment.
          token: rawToken,
          acceptUrl: `${deps.config.appUrl}/accept-invitation?token=${encodeURIComponent(rawToken)}`,
          note: 'Share this single-use link with the invited person. It expires in 7 days and is not shown again.',
        },
      });
    }),
  );

  router.post(
    '/organizations/:orgId/invitations/:invitationId/revoke',
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = String(req.params.orgId);
      const invitationId = String(req.params.invitationId);
      const ctx = await requireOrgAccess(deps, req, orgId, 'members:invite');
      const invitation = await deps.prisma.invitation.findFirst({ where: { id: invitationId, organizationId: orgId } });
      if (!invitation) throw Errors.notFound('Invitation');
      if (invitation.status !== 'PENDING') throw Errors.conflict('Only pending invitations can be revoked', { code: 'INVALID_STATE' });
      await deps.prisma.$transaction(async (tx) => {
        await tx.invitation.update({ where: { id: invitation.id }, data: { status: 'REVOKED' } });
        await recordAudit(tx, {
          organizationId: orgId,
          actorType: ctx.actorType,
          actorId: ctx.actorId,
          action: 'invitation.revoked',
          entityType: 'Invitation',
          entityId: invitation.id,
        });
      });
      res.json({ data: { ok: true } });
    }),
  );

  return router;
}

export { pageMeta, skipTake, hasPermission, getSystemRole };
