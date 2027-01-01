import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Prisma } from '@yvonne/database';
import { isAppError } from '@yvonne/shared';
import { ZodError } from 'zod';

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const id =
    typeof incoming === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(incoming)
      ? incoming
      : `req_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: { code: 'ROUTE_NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
    requestId: req.requestId,
  });
}

export function createErrorHandler(options: { log?: boolean } = {}): (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) => void {
  const log = options.log ?? true;
  return (err, req, res, _next) => {
    if (res.headersSent) {
      return;
    }
    if (isAppError(err)) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
        requestId: req.requestId,
      });
      return;
    }
    if (err instanceof ZodError) {
      res.status(422).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          details: { issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code })) },
        },
        requestId: req.requestId,
      });
      return;
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        res.status(409).json({
          error: { code: 'CONFLICT', message: 'A record with these details already exists' },
          requestId: req.requestId,
        });
        return;
      }
      if (err.code === 'P2025') {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Record not found' },
          requestId: req.requestId,
        });
        return;
      }
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' },
        requestId: req.requestId,
      });
      return;
    }
    if (log) {
      console.error(`[api] ${req.method} ${req.path} failed:`, err);
    }
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
      requestId: req.requestId,
    });
  };
}

export function accessLogMiddleware(logEnabled: boolean): RequestHandler {
  return (req, res, next) => {
    if (!logEnabled) {
      next();
      return;
    }
    const started = Date.now();
    res.on('finish', () => {
      if (req.path === '/api/v1/health') return;
      const ms = Date.now() - started;
      console.log(`[api] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms ${req.requestId}`);
    });
    next();
  };
}
