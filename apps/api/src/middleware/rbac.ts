import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Errors } from '@yvonne/shared';
import { hasPermission } from '@yvonne/permissions';

/** Require a permission against the resolved tenant grants (session role or API-token scopes). */
export function requirePermission(permission: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.tenant) {
      next(Errors.forbidden('No active business context'));
      return;
    }
    if (!hasPermission(req.tenant.grants, permission)) {
      next(
        Errors.forbidden(`Your role does not include the "${permission}" permission`, {
          requiredPermission: permission,
        }),
      );
      return;
    }
    next();
  };
}

/** Require a permission against the organization-level grants (no business selected). */
export function requireOrgPermission(
  grants: readonly string[],
  permission: string,
): void {
  if (!hasPermission(grants, permission)) {
    throw Errors.forbidden(`Your role does not include the "${permission}" permission`, {
      requiredPermission: permission,
    });
  }
}
