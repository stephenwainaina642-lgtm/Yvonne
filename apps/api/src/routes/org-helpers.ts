import type { Request } from 'express';
import { hasPermission, resolveRolePermissions } from '@yvonne/permissions';
import { Errors } from '@yvonne/shared';
import type { ActorType } from '@yvonne/database';
import type { AppDeps } from '../types';

export interface OrgContext {
  organizationId: string;
  organization: {
    id: string;
    name: string;
    slug: string;
    countryCode: string;
    baseCurrency: string;
    timezone: string;
  };
  userId: string | null;
  memberId: string | null;
  roleKey: string | null;
  grants: string[];
  actorId: string;
  actorType: ActorType;
}

/** Resolve the caller's access to an organization (session membership or same-org API token) and optionally check a permission. */
export async function requireOrgAccess(deps: Pick<AppDeps, 'prisma'>, req: Request, organizationId: string, permission?: string): Promise<OrgContext> {
  if (!req.auth) throw Errors.unauthorized();
  if (req.auth.kind === 'api_token') {
    if (req.auth.organizationId !== organizationId) {
      throw Errors.forbidden('This API token belongs to a different organization');
    }
    const organization = await deps.prisma.organization.findUnique({ where: { id: organizationId } });
    if (!organization) throw Errors.notFound('Organization');
    if (permission && !hasPermission(req.auth.scopes, permission)) {
      throw Errors.forbidden(`This API token does not include the "${permission}" scope`, { requiredPermission: permission });
    }
    return {
      organizationId,
      organization,
      userId: req.auth.createdById,
      memberId: null,
      roleKey: null,
      grants: [...req.auth.scopes],
      actorId: `api_token:${req.auth.tokenId}`,
      actorType: 'API_TOKEN',
    };
  }
  const membership = await deps.prisma.organizationMember.findFirst({
    where: { organizationId, userId: req.auth.userId, status: 'ACTIVE' },
    include: { role: true, organization: true },
  });
  if (!membership) {
    // Distinguish non-existent orgs from orgs the user can't see only for 404 on missing org.
    const exists = await deps.prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
    if (!exists) throw Errors.notFound('Organization');
    throw Errors.forbidden('You are not an active member of this organization', { code: 'NOT_ORG_MEMBER' });
  }
  const grants = resolveRolePermissions({ key: membership.role.key, permissions: membership.role.permissions });
  if (permission && !hasPermission(grants, permission)) {
    throw Errors.forbidden(`Your role does not include the "${permission}" permission`, { requiredPermission: permission });
  }
  return {
    organizationId,
    organization: membership.organization,
    userId: membership.userId,
    memberId: membership.id,
    roleKey: membership.role.key,
    grants,
    actorId: membership.userId,
    actorType: 'USER',
  };
}

export function sessionOnly(ctx: { actorType: ActorType; userId: string | null }): void {
  if (ctx.actorType !== 'USER' || !ctx.userId) {
    throw Errors.forbidden('This action requires a signed-in user');
  }
}

export function requestMeta(req: Request): { ipAddress: string | null; userAgent: string | null; requestId: string } {
  const ua = req.headers['user-agent'];
  return {
    ipAddress: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 300) : null,
    requestId: req.requestId ?? null,
  };
}
