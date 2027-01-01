import { Prisma, SYSTEM_ACCOUNTS, type Business, type Integration } from '@yvonne/database';
import {
  buildEcommerceJournalDraft,
  parseShopifyOrder,
  type EcommerceOrder,
} from '@yvonne/integration-ecommerce';
import {
  buildNexaPosJournalDraft,
  parseNexaPosSaleEvent,
  type NexaPosPostingMapping,
} from '@yvonne/integrations';
import { Errors, dec, formatDateOnly } from '@yvonne/shared';
import type { AppDeps, TenantContext } from '../types';
import { recordAudit } from '../lib/audit';
import { createJournalEntry, type JournalWithLines } from './accounting';

type Tx = Prisma.TransactionClient;

export interface ResolvedMapping extends NexaPosPostingMapping {
  autoPost: boolean;
  exchangeRate: string;
}

/** Build a mapping from the business's default chart of accounts. */
export async function defaultPostingMapping(db: Pick<Tx, 'account'>, businessId: string): Promise<ResolvedMapping> {
  const accounts = await db.account.findMany({
    where: { businessId, code: { in: [SYSTEM_ACCOUNTS.CASH, SYSTEM_ACCOUNTS.BANK, SYSTEM_ACCOUNTS.SALES_REVENUE, SYSTEM_ACCOUNTS.VAT_PAYABLE] } },
  });
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));
  const cash = byCode.get(SYSTEM_ACCOUNTS.CASH);
  const bank = byCode.get(SYSTEM_ACCOUNTS.BANK);
  const revenue = byCode.get(SYSTEM_ACCOUNTS.SALES_REVENUE);
  const vat = byCode.get(SYSTEM_ACCOUNTS.VAT_PAYABLE);
  if (!cash || !bank || !revenue || !vat) {
    throw Errors.unprocessable('The business chart of accounts is missing a default system account required for integration posting', 'ACCOUNT_NOT_FOUND');
  }
  return {
    paymentAccounts: { CASH: cash, BANK_TRANSFER: bank, CARD: bank, MOBILE_MONEY: bank, OTHER: cash },
    revenueAccountId: revenue,
    taxAccountId: vat,
    autoPost: true,
    exchangeRate: '1',
  };
}

async function validateMapping(tx: Tx, businessId: string, raw: unknown): Promise<ResolvedMapping> {
  if (typeof raw !== 'object' || raw === null) throw Errors.unprocessable('Integration mapping must be a JSON object', 'INVALID_MAPPING');
  const value = raw as Record<string, unknown>;
  const accountIds = new Set<string>();
  const revenueAccountId = typeof value.revenueAccountId === 'string' ? value.revenueAccountId : '';
  const taxAccountId = typeof value.taxAccountId === 'string' ? value.taxAccountId : '';
  if (!revenueAccountId) throw Errors.unprocessable('Mapping requires revenueAccountId', 'INVALID_MAPPING');
  accountIds.add(revenueAccountId);
  if (taxAccountId) accountIds.add(taxAccountId);
  const paymentAccounts: Partial<Record<keyof NexaPosPostingMapping['paymentAccounts'] & string, string>> = {};
  if (value.paymentAccounts && typeof value.paymentAccounts === 'object') {
    for (const [method, id] of Object.entries(value.paymentAccounts as Record<string, unknown>)) {
      if (typeof id !== 'string' || !id) continue;
      paymentAccounts[method as keyof typeof paymentAccounts] = id;
      accountIds.add(id);
    }
  }
  if (Object.keys(paymentAccounts).length === 0) {
    throw Errors.unprocessable('Mapping requires at least one paymentAccounts entry (e.g. CASH)', 'INVALID_MAPPING');
  }
  const accounts = await tx.account.findMany({ where: { businessId, id: { in: [...accountIds] } } });
  if (accounts.length !== accountIds.size) {
    throw Errors.unprocessable('Mapping references accounts that do not exist in this business', 'INVALID_MAPPING_ACCOUNT');
  }
  const inactive = accounts.find((a) => !a.isActive);
  if (inactive) throw Errors.unprocessable(`Mapping account ${inactive.code} (${inactive.name}) is inactive`, 'ACCOUNT_INACTIVE');
  const rateRaw = value.exchangeRate;
  const exchangeRate = typeof rateRaw === 'string' || typeof rateRaw === 'number' ? String(rateRaw) : '1';
  if (dec(exchangeRate).lte(0)) throw Errors.unprocessable('Mapping exchangeRate must be greater than zero', 'INVALID_MAPPING');
  return {
    paymentAccounts,
    revenueAccountId,
    taxAccountId: taxAccountId || (await defaultPostingMapping(tx, businessId)).taxAccountId,
    autoPost: value.autoPost !== false,
    exchangeRate,
  };
}

/** Load the active mapping for an event type, falling back to sale.completed then system defaults. */
export async function resolvePostingMapping(
  tx: Tx,
  integration: Pick<Integration, 'id' | 'businessId' | 'config'>,
  eventType: string,
): Promise<ResolvedMapping> {
  const candidates = eventType === 'sale.refunded' ? [eventType, 'sale.completed'] : [eventType];
  const row = await tx.accountingMapping.findFirst({
    where: { integrationId: integration.id, businessId: integration.businessId, eventType: { in: candidates }, isActive: true },
    orderBy: { updatedAt: 'desc' },
  });
  if (row) return validateMapping(tx, integration.businessId, row.mapping);
  const config = integration.config as Record<string, unknown> | null;
  if (config && typeof config.mapping === 'object' && config.mapping !== null) {
    return validateMapping(tx, integration.businessId, config.mapping);
  }
  return defaultPostingMapping(tx, integration.businessId);
}

export async function upsertPostingMapping(
  tx: Tx,
  tenant: TenantContext,
  integration: Pick<Integration, 'id' | 'businessId'>,
  input: { eventType: string; mapping: unknown; isActive?: boolean },
) {
  const validated = await validateMapping(tx, tenant.businessId, input.mapping);
  const stored = {
    paymentAccounts: validated.paymentAccounts,
    revenueAccountId: validated.revenueAccountId,
    taxAccountId: validated.taxAccountId,
    autoPost: validated.autoPost,
    exchangeRate: validated.exchangeRate,
  };
  const existing = await tx.accountingMapping.findFirst({
    where: { integrationId: integration.id, businessId: tenant.businessId, eventType: input.eventType },
  });
  if (existing) {
    return tx.accountingMapping.update({
      where: { id: existing.id },
      data: { mapping: stored as Prisma.InputJsonValue, isActive: input.isActive ?? true },
    });
  }
  return tx.accountingMapping.create({
    data: {
      integrationId: integration.id,
      businessId: tenant.businessId,
      eventType: input.eventType,
      mapping: stored as Prisma.InputJsonValue,
      isActive: input.isActive ?? true,
    },
  });
}

function systemTenant(business: Business, integration: Integration): TenantContext {
  return {
    organizationId: business.organizationId,
    businessId: business.id,
    business,
    businessName: business.name,
    baseCurrency: business.baseCurrency,
    countryCode: business.countryCode,
    timezone: business.timezone,
    memberId: null,
    userId: null,
    actorId: `integration:${integration.id}`,
    actorType: 'SYSTEM',
    roleKey: null,
    grants: [],
    today: formatDateOnly(new Date()),
  };
}

export interface ApplyEventOutcome {
  status: 'PROCESSED' | 'IGNORED';
  journalEntryId?: string;
  entryNumber?: string;
  journalStatus?: string;
  reason?: string;
}

function ecommerceKind(integration: Integration, eventType: string): 'SHOPIFY' | 'WOOCOMMERCE' | null {
  const config = (integration.config ?? {}) as Record<string, unknown>;
  const kind = typeof config.kind === 'string' ? config.kind.toUpperCase() : '';
  if (kind === 'SHOPIFY' || kind === 'WOOCOMMERCE') return kind;
  if (eventType.startsWith('orders/') || eventType === 'order.paid' || eventType === 'order.created') return 'SHOPIFY';
  return null;
}

async function applyEvent(tx: Tx, tenant: TenantContext, integration: Integration, event: { id: string; eventId: string; eventType: string; payload: unknown }): Promise<ApplyEventOutcome> {
  const sourceId = event.id;
  const common = {
    tenant,
    currency: tenant.baseCurrency,
  };

  if (integration.provider === 'NEXAPOS') {
    const parsed = parseNexaPosSaleEvent(event.payload);
    if (!parsed.ok) throw Errors.unprocessable(parsed.error, 'INVALID_NEXAPOS_EVENT');
    const sale = parsed.value;
    const mapping = await resolvePostingMapping(tx, integration, sale.type);
    const built = buildNexaPosJournalDraft(sale, mapping, mapping.exchangeRate);
    if (!built.ok) throw Errors.unprocessable(built.error, 'MAPPING_ERROR');
    const draft = built.draft;
    const journal = await createJournalEntry(tx, {
      ...common,
      date: formatDateOnly(draft.date),
      description: draft.description,
      reference: draft.reference,
      currency: draft.currency,
      exchangeRate: mapping.exchangeRate,
      lines: draft.lines.map((l) => ({ accountId: l.accountId, description: l.description, debit: l.debit, credit: l.credit })),
      source: 'INTEGRATION',
      sourceType: 'WebhookEvent',
      sourceId,
      posted: mapping.autoPost,
      idempotencyKey: `webhook:${integration.id}:${event.eventId}`,
      actorId: tenant.actorId,
    });
    return { status: 'PROCESSED', journalEntryId: journal.id, entryNumber: journal.entryNumber, journalStatus: journal.status };
  }

  if (integration.provider === 'OTHER' || integration.provider === 'STRIPE') {
    const kind = ecommerceKind(integration, event.eventType);
    if (!kind) {
      return { status: 'IGNORED', reason: `No automatic accounting handler is registered for provider ${integration.provider} and event type "${event.eventType}". The verified event was stored for manual review.` };
    }
    if (kind === 'WOOCOMMERCE') {
      return { status: 'IGNORED', reason: 'WooCommerce order parsing is not implemented yet. The verified event was stored for manual review.' };
    }
    const parsed = parseShopifyOrder(event.payload);
    if (!parsed.ok) throw Errors.unprocessable(parsed.error, 'INVALID_SHOPIFY_ORDER');
    const mapping = await resolvePostingMapping(tx, integration, event.eventType);
    const built = buildEcommerceJournalDraft(parsed.order as EcommerceOrder, mapping, mapping.exchangeRate);
    if (!built.ok) throw Errors.unprocessable(built.error, 'MAPPING_ERROR');
    const draft = built.draft;
    const journal = await createJournalEntry(tx, {
      ...common,
      date: formatDateOnly(draft.date),
      description: draft.description,
      reference: draft.reference,
      currency: draft.currency,
      exchangeRate: mapping.exchangeRate,
      lines: draft.lines.map((l) => ({ accountId: l.accountId, description: l.description, debit: l.debit, credit: l.credit })),
      source: 'INTEGRATION',
      sourceType: 'WebhookEvent',
      sourceId,
      posted: mapping.autoPost,
      idempotencyKey: `webhook:${integration.id}:${event.eventId}`,
      actorId: tenant.actorId,
    });
    return { status: 'PROCESSED', journalEntryId: journal.id, entryNumber: journal.entryNumber, journalStatus: journal.status };
  }

  return {
    status: 'IGNORED',
    reason: `Provider ${integration.provider} events are recorded but do not create journals automatically.`,
  };
}

/**
 * Process a stored WebhookEvent. Idempotent: a PROCESSED event is never re-applied.
 * The unique journal idempotency key also protects against duplicate accounting.
 */
export async function processWebhookEvent(
  deps: Pick<AppDeps, 'prisma'>,
  webhookEventId: string,
): Promise<{ eventId: string; status: string; result: unknown }> {
  const event = await deps.prisma.webhookEvent.findUnique({
    where: { id: webhookEventId },
    include: { integration: true, business: true },
  });
  if (!event) throw Errors.notFound('Webhook event');
  if (event.status === 'PROCESSED' || event.status === 'IGNORED') {
    return { eventId: event.id, status: event.status, result: event.result };
  }
  const tenant = systemTenant(event.business, event.integration);
  try {
    const outcome = await deps.prisma.$transaction(async (tx) => {
      await tx.webhookEvent.update({
        where: { id: event.id },
        data: { status: 'PROCESSING', attempts: { increment: 1 }, lastError: null },
      });
      // Throwing here rolls back partial journal writes and the PROCESSING mark;
      // the catch below records the event as FAILED.
      const result = await applyEvent(tx, tenant, event.integration, {
        id: event.id,
        eventId: event.eventId,
        eventType: event.eventType,
        payload: event.payload,
      });
      const updated = await tx.webhookEvent.update({
        where: { id: event.id },
        data: {
          status: result.status,
          processedAt: new Date(),
          result: result as unknown as Prisma.InputJsonValue,
          lastError: null,
        },
      });
      await tx.integration.update({ where: { id: event.integrationId }, data: { lastEventAt: new Date(), lastError: null } });
      await recordAudit(tx, {
        organizationId: event.business.organizationId,
        businessId: event.businessId,
        actorType: 'SYSTEM',
        actorId: `integration:${event.integrationId}`,
        action: 'integration.webhook_processed',
        entityType: 'WebhookEvent',
        entityId: event.id,
        after: result as unknown as Record<string, unknown>,
      });
      return { updated, result };
    });
    return { eventId: outcome.updated.id, status: outcome.updated.status, result: outcome.result };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Webhook processing failed';
    await deps.prisma.webhookEvent
      .update({
        where: { id: event.id },
        data: { status: 'FAILED', lastError: message.slice(0, 1000), processedAt: null },
      })
      .catch(() => undefined);
    await deps.prisma.integration
      .update({ where: { id: event.integrationId }, data: { lastError: message.slice(0, 500) } })
      .catch(() => undefined);
    return { eventId: event.id, status: 'FAILED', result: { error: message } };
  }
}

export type { JournalWithLines };
