import { canonicalJson, sha256Hex } from '@yvonne/shared';

const SENSITIVE_KEY_RE = /(password|secret|token|authorization|api[-_]?key|credential|cookie|session)/i;

/** Recursively remove values for keys that look like credentials or session material. */
export function redactSensitive<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((v) => redactSensitive(v)) as unknown as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitive(val);
      }
    }
    return out as T;
  }
  return value;
}

export interface AuditRecordLike {
  action: string;
  entityType: string;
  entityId?: string | null;
  actorId?: string | null;
  organizationId?: string | null;
  businessId?: string | null;
  before?: unknown;
  after?: unknown;
  createdAt?: Date | string;
}

/**
 * Deterministic hash for an audit record. Useful for exporting tamper-evident
 * audit trails where each record includes its hash.
 */
export function computeAuditHash(record: AuditRecordLike): string {
  const payload = canonicalJson({
    action: record.action,
    entityType: record.entityType,
    entityId: record.entityId ?? null,
    actorId: record.actorId ?? null,
    organizationId: record.organizationId ?? null,
    businessId: record.businessId ?? null,
    before: record.before ?? null,
    after: record.after ?? null,
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : (record.createdAt ?? null),
  });
  return sha256Hex(payload);
}

export interface AuditChainRecord extends AuditRecordLike {
  hash: string;
  previousHash?: string | null;
}

export function computeAuditChainHash(record: AuditRecordLike, previousHash: string | null): string {
  return sha256Hex(`${previousHash ?? 'GENESIS'}:${computeAuditHash(record)}`);
}

/** Return a compact before/after diff containing only changed top-level fields. */
export function diffRecords(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b = before ?? {};
  const a = after ?? {};
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const key of keys) {
    if (canonicalJson(b[key] ?? null) !== canonicalJson(a[key] ?? null)) {
      changedBefore[key] = b[key] ?? null;
      changedAfter[key] = a[key] ?? null;
    }
  }
  return { before: changedBefore, after: changedAfter };
}

/** Describe common audit actions in human-readable form for reports and UI. */
export function describeAuditAction(action: string): string {
  return action
    .split('.')
    .map((part) => part.replace(/_/g, ' '))
    .join(' ');
}
