import type { Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';

/** Validate input with Zod and throw a structured 422 AppError carrying issue details. */
export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
      code: i.code,
    }));
    const first = issues[0];
    const message = first ? `${first.path ? `${first.path}: ` : ''}${first.message}` : 'Validation failed';
    throw Errors.validation(message, { issues });
  }
  return result.data as z.infer<T>;
}

export function ok(res: Response, data: unknown, status = 200, meta?: Record<string, unknown>): void {
  res.status(status).json(meta ? { data, meta } : { data });
}

export function pageMeta(total: number, page: number, pageSize: number): Record<string, unknown> {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Convert `?page=&pageSize=` into Prisma skip/take plus metadata inputs. */
export function skipTake(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

export function clientIp(headers: Record<string, unknown>, fallback?: string): string | undefined {
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0]!.trim();
  return fallback;
}
