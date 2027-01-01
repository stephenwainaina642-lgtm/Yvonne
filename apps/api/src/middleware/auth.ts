import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Errors } from '@yvonne/shared';
import type { AppDeps } from '../types';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  csrfTokensMatch,
  hashToken,
  isApiTokenFormat,
  SESSION_COOKIE,
  verifySessionToken,
} from '../lib/tokens';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Resolves either a revocation-checked session cookie or a business-scoped API token. Never rejects by itself. */
export function createAuthenticate(deps: AppDeps): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
        const raw = header.slice(7).trim();
        if (!isApiTokenFormat(raw)) {
          next();
          return;
        }
        const token = await deps.prisma.apiToken.findUnique({ where: { tokenHash: hashToken(raw) } });
        if (!token || token.revokedAt || (token.expiresAt && token.expiresAt.getTime() <= Date.now())) {
          next();
          return;
        }
        req.auth = {
          kind: 'api_token',
          tokenId: token.id,
          tokenName: token.name,
          organizationId: token.organizationId,
          businessId: token.businessId,
          scopes: token.scopes,
          createdById: token.createdById,
        };
        void deps.prisma.apiToken
          .update({ where: { id: token.id }, data: { lastUsedAt: new Date() } })
          .catch(() => undefined);
        next();
        return;
      }

      const cookieToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
      if (!cookieToken) {
        next();
        return;
      }
      const payload = await verifySessionToken(cookieToken, deps.config.sessionJwtSecret);
      if (!payload) {
        next();
        return;
      }
      const session = await deps.prisma.session.findUnique({
        where: { id: payload.sessionId },
        include: { user: true },
      });
      if (
        !session ||
        session.revokedAt ||
        session.expiresAt.getTime() <= Date.now() ||
        session.userId !== payload.userId ||
        session.tokenHash !== hashToken(cookieToken) ||
        !session.user.isActive
      ) {
        next();
        return;
      }
      req.auth = {
        kind: 'session',
        userId: session.userId,
        sessionId: session.id,
        name: session.user.name,
        email: session.user.email,
      };
      void deps.prisma.session
        .update({ where: { id: session.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(Errors.unauthorized());
    return;
  }
  next();
}

/**
 * CSRF double-submit protection for cookie-authenticated mutations.
 * Bearer API-token requests carry no ambient credentials and are exempt.
 */
export function csrfGuard(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.kind !== 'session' || SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const cookieValue = req.cookies?.[CSRF_COOKIE] as string | undefined;
  const headerValue = req.headers[CSRF_HEADER];
  if (!csrfTokensMatch(cookieValue, typeof headerValue === 'string' ? headerValue : undefined)) {
    next(Errors.forbidden('CSRF validation failed. Refresh the page and try again.', { reason: 'CSRF_FAILED' }));
    return;
  }
  next();
}

export function requireCsrfHeaderForLogout(req: Request, _res: Response, next: NextFunction): void {
  next();
}

/** Wrap async route handlers so rejections reach the error middleware. */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
