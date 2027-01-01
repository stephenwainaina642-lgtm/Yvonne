import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Errors } from '@yvonne/shared';
import { resolveRolePermissions } from '@yvonne/permissions';
import { todayInTimeZone } from '@yvonne/agent-core';
import type { AppDeps, TenantContext } from '../types';

/**
 * Resolve the active business tenant for the authenticated actor.
 *
 *  • Session actors must have an ACTIVE organization membership. The business is
 *    selected from `X-Business-Id` (or defaults to the first accessible business),
 *    must belong to that organization and be reachable through BusinessAccess
 *    unless the role is an all-business role (owner/administrator/business_owner).
 *  • API tokens are pinned to their own business; a conflicting X-Business-Id is rejected.
 */
export function createTenantResolver(deps: AppDeps): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        // Unauthenticated requests are allowed through here; public auth
        // routes (register/login) are mounted before this in app.ts, and
        // protected routes enforce auth via requirePermission/requireAuth.
        next();
        return;
      }
      const requestedBusinessId =
        typeof req.headers['x-business-id'] === 'string' && req.headers['x-business-id'].trim()
          ? req.headers['x-business-id'].trim()
          : undefined;
      const { prisma } = deps;

      if (req.auth.kind === 'api_token') {
        if (requestedBusinessId && requestedBusinessId !== req.auth.businessId) {
          next(Errors.forbidden('API token is scoped to a different business', { code: 'TOKEN_BUSINESS_MISMATCH' }));
          return;
        }
        const business = await prisma.business.findFirst({
          where: { id: req.auth.businessId, organizationId: req.auth.organizationId, isActive: true },
        });
        if (!business) {
          next(Errors.forbidden('The business for this API token is not available'));
          return;
        }
        const tenant: TenantContext = {
          organizationId: business.organizationId,
          businessId: business.id,
          business,
          businessName: business.name,
          baseCurrency: business.baseCurrency,
          countryCode: business.countryCode,
          timezone: business.timezone,
          memberId: null,
          userId: req.auth.createdById,
          actorId: `api_token:${req.auth.tokenId}`,
          actorType: 'API_TOKEN',
          roleKey: null,
          grants: [...req.auth.scopes],
          today: todayInTimeZone(business.timezone),
        };
        req.tenant = tenant;
        next();
        return;
      }

      const membership = await prisma.organizationMember.findFirst({
        where: { userId: req.auth.userId, status: 'ACTIVE' },
        include: { role: true, businessAccess: true, organization: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!membership) {
        next(Errors.forbidden('You do not belong to an active organization', { code: 'NO_ORGANIZATION' }));
        return;
      }
      const allBusinessRole = ['owner', 'administrator', 'business_owner'].includes(membership.role.key);
      const accessibleIds = new Set(membership.businessAccess.map((ba) => ba.businessId));

      let business;
      if (requestedBusinessId) {
        business = await prisma.business.findFirst({
          where: { id: requestedBusinessId, organizationId: membership.organizationId, isActive: true },
        });
        if (business && !allBusinessRole && !accessibleIds.has(business.id)) {
          next(Errors.forbidden('You do not have access to this business', { code: 'BUSINESS_ACCESS_DENIED' }));
          return;
        }
      } else {
        const where = allBusinessRole
          ? { organizationId: membership.organizationId, isActive: true }
          : {
              organizationId: membership.organizationId,
              isActive: true,
              id: { in: [...accessibleIds] },
            };
        business = await prisma.business.findFirst({ where, orderBy: { createdAt: 'asc' } });
      }
      if (!business) {
        next(Errors.notFound('Business', 'BUSINESS_NOT_FOUND'));
        return;
      }

      const grants = resolveRolePermissions({
        key: membership.role.key,
        permissions: membership.role.permissions,
      });
      const tenant: TenantContext = {
        organizationId: membership.organizationId,
        businessId: business.id,
        business,
        businessName: business.name,
        baseCurrency: business.baseCurrency,
        countryCode: business.countryCode,
        timezone: business.timezone,
        memberId: membership.id,
        userId: req.auth.userId,
        actorId: req.auth.userId,
        actorType: 'USER',
        roleKey: membership.role.key,
        grants,
        today: todayInTimeZone(business.timezone),
      };
      req.tenant = tenant;
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** Return the resolved tenant or throw (for handlers mounted behind the resolver). */
export function getTenant(req: Request): TenantContext {
  if (!req.tenant) throw Errors.forbidden('No active business context');
  return req.tenant;
}

/** Organization-only context for routes that operate without a selected business. */
export async function requireOrganizationContext(req: Request, deps: AppDeps) {
  if (!req.auth) throw Errors.unauthorized();
  if (req.auth.kind === 'api_token') {
    const organization = await deps.prisma.organization.findUnique({ where: { id: req.auth.organizationId } });
    if (!organization) throw Errors.notFound('Organization');
    return { organizationId: organization.id, organization, memberId: null as string | null, roleKey: null as string | null, grants: [...req.auth.scopes], actorId: `api_token:${req.auth.tokenId}`, actorType: 'API_TOKEN' as const, userId: req.auth.createdById };
  }
  const membership = await deps.prisma.organizationMember.findFirst({
    where: { userId: req.auth.userId, status: 'ACTIVE' },
    include: { role: true, organization: true },
  });
  if (!membership) throw Errors.forbidden('You do not belong to an active organization', { code: 'NO_ORGANIZATION' });
  return {
    organizationId: membership.organizationId,
    organization: membership.organization,
    memberId: membership.id,
    roleKey: membership.role.key,
    grants: resolveRolePermissions({ key: membership.role.key, permissions: membership.role.permissions }),
    actorId: req.auth.userId,
    actorType: 'USER' as const,
    userId: req.auth.userId,
  };
}
