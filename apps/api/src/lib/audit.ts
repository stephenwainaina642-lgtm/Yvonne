import type { ActorType, Prisma, PrismaClient } from '@yvonne/database';
import { redactSensitive } from '@yvonne/audit';

type Db = PrismaClient | Prisma.TransactionClient;

export interface AuditInput {
  organizationId?: string | null;
  businessId?: string | null;
  actorType: ActorType;
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

function json(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return redactSensitive(JSON.parse(JSON.stringify(value))) as Prisma.InputJsonValue;
}

/** Append-only audit trail. Never throws into the calling business flow unless explicitly awaited by caller? It writes directly. */
export async function recordAudit(db: Db, input: AuditInput): Promise<void> {
  await db.auditLog.create({
    data: {
      organizationId: input.organizationId ?? null,
      businessId: input.businessId ?? null,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      before: json(input.before),
      after: json(input.after),
      metadata: json(input.metadata),
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      requestId: input.requestId ?? null,
    },
  });
}

export async function recordAuditSafe(db: Db, input: AuditInput): Promise<void> {
  try {
    await recordAudit(db, input);
  } catch (error) {
    console.error('[audit] failed to record audit log', error instanceof Error ? error.message : error);
  }
}

export async function recordSecurityEvent(
  db: Db,
  input: {
    organizationId?: string | null;
    userId?: string | null;
    type: string;
    severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await db.securityEvent.create({
      data: {
        organizationId: input.organizationId ?? null,
        userId: input.userId ?? null,
        type: input.type,
        severity: input.severity ?? 'LOW',
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        metadata: json(input.metadata),
      },
    });
  } catch (error) {
    console.error('[security] failed to record security event', error instanceof Error ? error.message : error);
  }
}
