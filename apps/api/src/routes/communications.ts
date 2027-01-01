import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@yvonne/database';
import { Errors } from '@yvonne/shared';
import { evaluateActionPolicy } from '@yvonne/permissions';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { createApprovalRequest, loadPolicies } from '../services/approval-service';
import { sendApprovedEmail } from '../services/email-send';
import {
  GMAIL_SCOPES,
  MICROSOFT_SCOPES,
  buildGmailAuthUrl,
  buildGmailTokenRequest,
  buildMicrosoftAuthUrl,
  buildMicrosoftTokenRequest,
  createOAuthState,
  decryptSecret,
  encryptSecret,
  getGmailConfig,
  getMicrosoftConfig,
  normalizeGmailTokens,
  normalizeMicrosoftTokens,
  verifyOAuthState,
} from '@yvonne/email';
import { getGmailProfile, parseGmailMessage } from '@yvonne/integration-gmail';
import { getOutlookProfile, listOutlookMessages } from '@yvonne/integration-microsoft';

type OAuthProviderParam = 'gmail' | 'outlook';

const oauthProviderSchema = z.enum(['gmail', 'outlook']);

export function createCommunicationsRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Email accounts (Gmail / Outlook) ───────────────────────────────────────

  router.get(
    '/email-accounts',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const accounts = await deps.prisma.emailAccount.findMany({
        where: { organizationId: tenant.organizationId },
        orderBy: { emailAddress: 'asc' },
      });
      res.json({ data: accounts });
    }),
  );

  router.post(
    '/email-accounts',
    requirePermission('communications:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          provider: z.enum(['GMAIL', 'OUTLOOK']),
          emailAddress: z.string().trim().email().max(254),
          displayName: z.string().trim().max(120).optional(),
        }),
        req.body,
      );
      const account = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.emailAccount.create({
          data: {
            organizationId: tenant.organizationId,
            provider: input.provider,
            emailAddress: input.emailAddress,
            displayName: input.displayName ?? null,
            status: 'DISCONNECTED',
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'email_account.created',
          entityType: 'EmailAccount',
          entityId: created.id,
          after: { provider: created.provider, emailAddress: created.emailAddress, status: created.status },
        });
        return created;
      });
      res.status(201).json({ data: { account } });
    }),
  );

  router.get(
    '/email-accounts/:id',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const account = await deps.prisma.emailAccount.findFirst({
        where: { id, organizationId: tenant.organizationId },
      });
      if (!account) throw Errors.notFound('Email account');
      res.json({ data: { account } });
    }),
  );

  // ── Conversations & messages ───────────────────────────────────────────────

  router.get(
    '/conversations',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = validateBody(z.object({ emailAccountId: z.string().cuid().optional() }), req.query);
      const where: Prisma.ConversationWhereInput = { businessId: tenant.businessId };
      if (query.emailAccountId) {
        where.emailAccountId = query.emailAccountId;
      }
      const conversations = await deps.prisma.conversation.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
      });
      res.json({ data: conversations });
    }),
  );

  router.get(
    '/conversations/:id/messages',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const conversation = await deps.prisma.conversation.findFirst({
        where: { id, businessId: tenant.businessId },
      });
      if (!conversation) throw Errors.notFound('Conversation');
      const messages = await deps.prisma.emailMessage.findMany({
        where: { conversationId: id },
        orderBy: { receivedAt: 'asc' },
      });
      res.json({ data: messages });
    }),
  );

  // ── Send a draft message (email.send action, policy-aware) ─────────────────

  router.post(
    '/messages/:id/send',
    requirePermission('communications:send'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const messageId = z.string().cuid().parse(req.params.id);
      const message = await deps.prisma.emailMessage.findFirst({
        where: { id: messageId, conversation: { businessId: tenant.businessId } },
        include: { conversation: true },
      });
      if (!message) throw Errors.notFound('Email message');
      if (message.draftStatus === 'SENT') {
        throw Errors.conflict('This email message is already sent', { code: 'ALREADY_SENT' });
      }
      if (!message.draftBody || !message.draftBody.trim()) {
        throw Errors.unprocessable('The email draft is empty. Save a draft body before sending.', 'EMPTY_EMAIL_DRAFT');
      }

      const policies = await loadPolicies(deps.prisma, tenant.businessId);
      const decision = evaluateActionPolicy('email.send', {
        amount: null,
        policies: policies.filter((p) => p.actionType === 'email.send'),
      });

      if (decision === 'AUTO') {
        const sent = await sendApprovedEmail(deps, tenant, { emailMessageId: messageId });
        res.json({ data: { sent: true, email: sent } });
        return;
      }

      const approval = await createApprovalRequest(deps.prisma, tenant, {
        actionType: 'email.send',
        title: `Send email draft for "${message.conversation.subject}"`,
        description: `Approval requested to send the email draft for "${message.conversation.subject}" to ${message.conversation.counterpartyEmail}. This is a controlled outgoing message. Posted emails cannot be edited or deleted.`,
        payload: { emailMessageId: messageId },
        requestedById: tenant.userId ?? tenant.actorId,
        requestedByType: tenant.actorType,
      });

      res.status(202).json({
        data: {
          status: 'PENDING_APPROVAL',
          approvalRequest: approval,
          note: 'The email send is a controlled action. A different human must approve it before the message is sent.',
        },
      });
    }),
  );

  // ── Gmail / Outlook OAuth ──────────────────────────────────────────────────

  router.get(
    '/oauth/:provider/start',
    requirePermission('communications:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      if (!tenant.userId) throw Errors.forbidden('OAuth connection requires a signed-in user');
      const provider: OAuthProviderParam = oauthProviderSchema.parse(req.params.provider);
      const env = deps.config?.env ?? process.env;
      const config = provider === 'gmail' ? getGmailConfig(env) : getMicrosoftConfig(env);
      if (!config) throw Errors.notConfigured(provider === 'gmail' ? 'Gmail OAuth' : 'Microsoft OAuth');

      const state = createOAuthState(
        { provider, organizationId: tenant.organizationId, userId: tenant.userId },
        deps.config.sessionJwtSecret,
      );
      const authorizationUrl =
        provider === 'gmail' ? buildGmailAuthUrl(config, state) : buildMicrosoftAuthUrl(config, state);
      res.json({ data: { authorizationUrl, provider } });
    }),
  );

  router.get(
    '/oauth/:provider/callback',
    asyncHandler(async (req: Request, res: Response) => {
      const provider: OAuthProviderParam = oauthProviderSchema.parse(req.params.provider);
      const query = validateBody(
        z.object({ code: z.string().trim().min(1).optional(), state: z.string().trim().min(1), error: z.string().optional() }),
        req.query,
      );
      const state = verifyOAuthState(query.state, deps.config.sessionJwtSecret);
      if (!state || state.provider !== provider) {
        throw Errors.unauthorized('Invalid or expired OAuth state');
      }
      if (query.error || !query.code) {
        throw Errors.validation(query.error ?? 'OAuth provider did not return an authorization code');
      }

      const env = deps.config?.env ?? process.env;
      const config = provider === 'gmail' ? getGmailConfig(env) : getMicrosoftConfig(env);
      if (!config) throw Errors.notConfigured(provider === 'gmail' ? 'Gmail OAuth' : 'Microsoft OAuth');

      const tokenRequest =
        provider === 'gmail'
          ? buildGmailTokenRequest(config, query.code)
          : buildMicrosoftTokenRequest(config, query.code);
      const fetchImpl = deps.fetchImpl ?? fetch;
      const tokenRes = await fetchImpl(tokenRequest.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(tokenRequest.body).toString(),
      });
      if (!tokenRes.ok) {
        throw Errors.unprocessable(`OAuth token exchange failed (${tokenRes.status})`, 'OAUTH_TOKEN_EXCHANGE_FAILED');
      }
      const rawTokens = (await tokenRes.json()) as Record<string, unknown>;
      const tokens = provider === 'gmail' ? normalizeGmailTokens(rawTokens) : normalizeMicrosoftTokens(rawTokens);
      if (!tokens.accessToken) {
        throw Errors.unprocessable('OAuth provider did not return an access token', 'OAUTH_TOKEN_MISSING');
      }

      const profile =
        provider === 'gmail'
          ? await getGmailProfile(tokens.accessToken, fetchImpl)
          : await getOutlookProfile(tokens.accessToken, fetchImpl);
      if (!profile.emailAddress) {
        throw Errors.unprocessable('OAuth provider did not return an email address', 'OAUTH_PROFILE_MISSING');
      }

      const emailAddress = profile.emailAddress.toLowerCase();
      const encryptedCredentials = encryptSecret(JSON.stringify(tokens), deps.config.encryptionKey);
      const scopes = tokens.scope?.split(/\s+/).filter(Boolean) ?? (provider === 'gmail' ? GMAIL_SCOPES : MICROSOFT_SCOPES);
      const expiresAt = tokens.expiresAt ? new Date(tokens.expiresAt) : null;

      const account = await deps.prisma.$transaction(async (tx) => {
        const saved = await tx.emailAccount.upsert({
          where: {
            organizationId_provider_emailAddress: {
              organizationId: state.organizationId,
              provider: provider === 'gmail' ? 'GMAIL' : 'OUTLOOK',
              emailAddress,
            },
          },
          update: {
            displayName: 'displayName' in profile ? profile.displayName ?? null : null,
            encryptedCredentials,
            scopes,
            tokenExpiresAt: expiresAt,
            status: 'CONNECTED',
          },
          create: {
            organizationId: state.organizationId,
            provider: provider === 'gmail' ? 'GMAIL' : 'OUTLOOK',
            emailAddress,
            displayName: 'displayName' in profile ? profile.displayName ?? null : null,
            encryptedCredentials,
            scopes,
            tokenExpiresAt: expiresAt,
            status: 'CONNECTED',
          },
        });
        await recordAudit(tx, {
          organizationId: state.organizationId,
          actorType: 'USER',
          actorId: state.userId,
          action: 'email_account.connected',
          entityType: 'EmailAccount',
          entityId: saved.id,
          after: { provider: saved.provider, emailAddress: saved.emailAddress, status: saved.status },
        });
        return saved;
      });

      res.json({ data: { connected: true, accountId: account.id, provider: account.provider, emailAddress } });
    }),
  );

  // ── Drafts ─────────────────────────────────────────────────────────────────

  router.get(
    '/drafts',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const drafts = await deps.prisma.emailMessage.findMany({
        where: { conversation: { businessId: tenant.businessId }, draftStatus: { in: ['DRAFT', 'PENDING_APPROVAL'] } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { conversation: { select: { subject: true, counterpartyEmail: true } } },
      });
      res.json({ data: drafts });
    }),
  );

  router.post(
    '/drafts',
    requirePermission('communications:draft'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(
        z.object({
          emailAccountId: z.string().cuid(),
          toAddresses: z.array(z.string().email()).min(1),
          ccAddresses: z.array(z.string().email()).default([]),
          subject: z.string().trim().min(1).max(500),
          bodyText: z.string().trim().min(1).max(20000),
          conversationId: z.string().cuid().optional(),
        }),
        req.body,
      );
      const account = await deps.prisma.emailAccount.findFirst({ where: { id: input.emailAccountId, organizationId: tenant.organizationId } });
      if (!account) throw Errors.notFound('Email account');
      const draft = await deps.prisma.$transaction(async (tx) => {
        const conversation = input.conversationId
          ? await tx.conversation.findFirst({ where: { id: input.conversationId, businessId: tenant.businessId } })
          : null;
        const conv =
          conversation ??
          (await tx.conversation.create({
            data: {
              businessId: tenant.businessId,
              emailAccountId: account.id,
              subject: input.subject,
              counterpartyEmail: input.toAddresses[0]!,
              lastMessageAt: new Date(),
            },
          }));
        const msg = await tx.emailMessage.create({
          data: {
            conversationId: conv.id,
            emailAccountId: account.id,
            direction: 'OUTBOUND',
            fromAddress: account.emailAddress,
            toAddresses: input.toAddresses,
            ccAddresses: input.ccAddresses,
            subject: input.subject,
            bodyText: input.bodyText,
            draftBody: input.bodyText,
            receivedAt: new Date(),
            classification: 'UNCLASSIFIED',
            draftStatus: 'DRAFT',
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'email.draft_created',
          entityType: 'EmailMessage',
          entityId: msg.id,
          after: { to: input.toAddresses, subject: input.subject },
        });
        return msg;
      });
      res.status(201).json({ data: { draft } });
    }),
  );

  router.patch(
    '/drafts/:id',
    requirePermission('communications:draft'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(
        z.object({
          toAddresses: z.array(z.string().email()).min(1).optional(),
          ccAddresses: z.array(z.string().email()).optional(),
          subject: z.string().trim().min(1).max(500).optional(),
          bodyText: z.string().trim().min(1).max(20000).optional(),
        }),
        req.body,
      );
      const existing = await deps.prisma.emailMessage.findFirst({
        where: { id, conversation: { businessId: tenant.businessId }, direction: 'OUTBOUND', draftStatus: { in: ['DRAFT', 'PENDING_APPROVAL'] } },
      });
      if (!existing) throw Errors.notFound('Draft');
      const updated = await deps.prisma.emailMessage.update({
        where: { id: existing.id },
        data: {
          ...(input.toAddresses ? { toAddresses: input.toAddresses } : {}),
          ...(input.ccAddresses ? { ccAddresses: input.ccAddresses } : {}),
          ...(input.subject ? { subject: input.subject } : {}),
          ...(input.bodyText ? { bodyText: input.bodyText, draftBody: input.bodyText } : {}),
        },
      });
      res.json({ data: { draft: updated } });
    }),
  );

  // ── Classification (deterministic rules) ──────────────────────────────────

  router.post(
    '/messages/:id/classify',
    requirePermission('communications:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const msg = await deps.prisma.emailMessage.findFirst({
        where: { id, conversation: { businessId: tenant.businessId } },
      });
      if (!msg) throw Errors.notFound('Email message');
      const { classification, confidence, requiresAction } = classifyEmail(msg.subject, msg.bodyText ?? msg.snippet ?? '');
      const updated = await deps.prisma.emailMessage.update({
        where: { id: msg.id },
        data: { classification, classificationConfidence: confidence, requiresAction },
      });
      res.json({ data: { message: updated } });
    }),
  );

  // ── Inbox sync (uses stored OAuth tokens when available) ───────────────────

  router.post(
    '/email-accounts/:id/sync',
    requirePermission('communications:sync'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const account = await deps.prisma.emailAccount.findFirst({ where: { id, organizationId: tenant.organizationId } });
      if (!account) throw Errors.notFound('Email account');
      if (account.status !== 'CONNECTED') throw Errors.conflict('Email account is not connected');
      const accountWithCreds = await deps.prisma.emailAccount.findUnique({
        where: { id: account.id },
        select: { encryptedCredentials: true },
      });
      const credsJson = accountWithCreds?.encryptedCredentials
        ? decryptSecret(accountWithCreds.encryptedCredentials, deps.config.encryptionKey)
        : null;
      let accessToken: string | null = null;
      if (credsJson) {
        try {
          accessToken = (JSON.parse(credsJson) as { accessToken?: string }).accessToken ?? null;
        } catch {
          accessToken = null;
        }
      }
      if (!accessToken) {
        throw Errors.notConfigured(`${account.provider} access token (reconnect the account)`);
      }
      const fetchImpl = deps.fetchImpl ?? fetch;
      let parsed: Array<import('@yvonne/integration-gmail').ParsedEmail> = [];
      if (account.provider === 'OUTLOOK') {
        parsed = await listOutlookMessages(accessToken, { top: 25 }, fetchImpl);
      } else if (account.provider === 'GMAIL') {
        const listRes = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!listRes.ok) throw Errors.unprocessable(`Gmail sync failed (${listRes.status})`, 'GMAIL_SYNC_FAILED');
        const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
        const ids = (listData.messages ?? []).slice(0, 25).map((m) => m.id);
        for (const msgId of ids) {
          const msgRes = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=full`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!msgRes.ok) continue;
          const resource = (await msgRes.json()) as import('@yvonne/integration-gmail').GmailMessageResource;
          parsed.push(parseGmailMessage(resource));
        }
      } else {
        throw Errors.unprocessable(`Inbox sync is not implemented for provider ${account.provider}`, 'SYNC_NOT_SUPPORTED');
      }

      let created = 0;
      for (const msg of parsed) {
        const existing = await deps.prisma.emailMessage.findFirst({
          where: { emailAccountId: account.id, providerMessageId: msg.providerMessageId },
        });
        if (existing) continue;
        const { classification, confidence, requiresAction } = classifyEmail(msg.subject, msg.bodyText || msg.snippet);
        await deps.prisma.$transaction(async (tx) => {
          const conv = await tx.conversation.create({
            data: {
              businessId: tenant.businessId,
              emailAccountId: account.id,
              subject: msg.subject,
              counterpartyEmail: msg.from.address || 'unknown@unknown.invalid',
              lastMessageAt: msg.receivedAt,
            },
          });
          await tx.emailMessage.create({
            data: {
              conversationId: conv.id,
              emailAccountId: account.id,
              providerMessageId: msg.providerMessageId,
              direction: 'INBOUND',
              fromAddress: msg.from.address || 'unknown@unknown.invalid',
              toAddresses: msg.to,
              ccAddresses: msg.cc,
              subject: msg.subject,
              snippet: msg.snippet,
              bodyText: msg.bodyText,
              receivedAt: msg.receivedAt,
              classification,
              classificationConfidence: confidence,
              requiresAction,
              draftStatus: 'NONE',
            },
          });
        });
        created++;
      }

      await deps.prisma.emailAccount.update({ where: { id: account.id }, data: { lastSyncedAt: new Date() } });
      res.json({ data: { synced: true, provider: account.provider, fetched: parsed.length, created } });
    }),
  );

  return router;
}

function classifyEmail(subject: string, body: string): { classification: 'INVOICE' | 'STATEMENT' | 'REMITTANCE' | 'QUERY' | 'OTHER' | 'UNCLASSIFIED'; confidence: number; requiresAction: boolean } {
  const text = `${subject} ${body}`.toLowerCase();
  const rules: Array<{ match: RegExp; classification: 'INVOICE' | 'STATEMENT' | 'REMITTANCE' | 'QUERY' | 'OTHER'; confidence: number; requiresAction: boolean }> = [
    { match: /\b(invoice|inv-|amount due|due date|tax invoice)\b/, classification: 'INVOICE', confidence: 0.82, requiresAction: true },
    { match: /\b(statement of account|account statement|monthly statement)\b/, classification: 'STATEMENT', confidence: 0.8, requiresAction: true },
    { match: /\b(remittance|payment advice|proof of payment|paid|mpesa confirmation)\b/, classification: 'REMITTANCE', confidence: 0.8, requiresAction: false },
    { match: /\b(query|question|clarify|dispute|support|help|cannot|error)\b/, classification: 'QUERY', confidence: 0.62, requiresAction: true },
  ];
  for (const rule of rules) {
    if (rule.match.test(text)) return { classification: rule.classification, confidence: rule.confidence, requiresAction: rule.requiresAction };
  }
  return { classification: 'OTHER', confidence: 0.45, requiresAction: false };
}
