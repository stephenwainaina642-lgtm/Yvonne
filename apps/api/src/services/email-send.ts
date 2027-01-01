import type { EmailAccount } from '@yvonne/database';
import { decryptSecret, encryptSecret, getGmailConfig, getMicrosoftConfig } from '@yvonne/email';
import { refreshMicrosoftAccessToken, sendOutlookMessage } from '@yvonne/integration-microsoft';
import { refreshGmailAccessToken, sendGmailMessage } from '@yvonne/integration-gmail';
import { Errors } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { AppDeps, TenantContext } from '../types';

interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

export function readAccountTokens(account: Pick<EmailAccount, 'encryptedCredentials'>, encryptionKey: string): StoredTokens {
  if (!account.encryptedCredentials) throw Errors.unprocessable('This email account has no stored credentials. Reconnect it.', 'EMAIL_NOT_CONNECTED');
  let parsed: StoredTokens;
  try {
    parsed = JSON.parse(decryptSecret(account.encryptedCredentials, encryptionKey)) as StoredTokens;
  } catch {
    throw Errors.unprocessable('Stored email credentials could not be decrypted. Reconnect the account.', 'EMAIL_CREDENTIALS_INVALID');
  }
  if (!parsed.accessToken) throw Errors.unprocessable('Stored email credentials are incomplete. Reconnect the account.', 'EMAIL_CREDENTIALS_INVALID');
  return parsed;
}

/**
 * Return a usable access token for an email account, refreshing it when it is
 * near expiry. Throws a clear error when OAuth client configuration is absent.
 */
export async function getEmailAccessToken(deps: AppDeps, account: EmailAccount): Promise<string> {
  const tokens = readAccountTokens(account, deps.config.encryptionKey);
  const expiresAt = tokens.expiresAt ? new Date(tokens.expiresAt).getTime() : 0;
  if (expiresAt && expiresAt > Date.now() + 60_000) return tokens.accessToken;
  if (!tokens.refreshToken) {
    if (expiresAt && expiresAt > Date.now()) return tokens.accessToken;
    throw Errors.unprocessable('The email access token has expired and no refresh token is stored. Reconnect the account.', 'EMAIL_TOKEN_EXPIRED');
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  let refreshed: { accessToken: string; expiresAt: Date; refreshToken?: string };
  if (account.provider === 'GMAIL') {
    const config = getGmailConfig(deps.config.env);
    if (!config) throw Errors.notConfigured('Gmail OAuth');
    refreshed = await refreshGmailAccessToken(tokens.refreshToken, config, fetchImpl);
  } else {
    const config = getMicrosoftConfig(deps.config.env);
    if (!config) throw Errors.notConfigured('Microsoft OAuth');
    refreshed = await refreshMicrosoftAccessToken(tokens.refreshToken, config, fetchImpl);
  }
  const next: StoredTokens = {
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken ?? tokens.refreshToken,
    expiresAt: refreshed.expiresAt.toISOString(),
  };
  await deps.prisma.emailAccount.update({
    where: { id: account.id },
    data: { encryptedCredentials: encryptSecret(JSON.stringify(next), deps.config.encryptionKey), tokenExpiresAt: refreshed.expiresAt, status: 'CONNECTED' },
  });
  return refreshed.accessToken;
}

export async function sendViaEmailAccount(
  deps: AppDeps,
  account: EmailAccount,
  params: { to: string; subject: string; body: string; inReplyTo?: string },
): Promise<{ providerMessageId: string | null }> {
  const accessToken = await getEmailAccessToken(deps, account);
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (account.provider === 'GMAIL') {
    const sent = await sendGmailMessage(
      accessToken,
      { from: account.emailAddress, to: params.to, subject: params.subject, body: params.body, inReplyTo: params.inReplyTo },
      fetchImpl,
    );
    return { providerMessageId: sent.id ?? null };
  }
  await sendOutlookMessage(
    accessToken,
    { to: params.to, subject: params.subject, body: params.body, replyToMessageId: params.inReplyTo },
    fetchImpl,
  );
  return { providerMessageId: null };
}

export interface SendEmailResult {
  to: string;
  subject: string;
  from: string;
  providerMessageId: string | null;
  emailMessageId: string;
}

/**
 * Execute an approved `email.send` action. Either sends a stored draft message
 * (`emailMessageId`) as a reply, or sends a fresh email prepared by the assistant
 * (`to`, `subject`, `body`) from the organization's first connected account.
 */
export async function sendApprovedEmail(
  deps: AppDeps,
  tenant: TenantContext,
  payload: Record<string, unknown>,
  approvalRequestId?: string,
): Promise<SendEmailResult> {
  const messageId = typeof payload.emailMessageId === 'string' ? payload.emailMessageId : undefined;
  if (messageId) {
    const message = await deps.prisma.emailMessage.findFirst({
      where: { id: messageId, conversation: { businessId: tenant.businessId, emailAccount: { organizationId: tenant.organizationId } } },
      include: { conversation: { include: { emailAccount: true } } },
    });
    if (!message) throw Errors.notFound('Email message');
    if (message.draftStatus === 'SENT' && message.sentAt) {
      return {
        to: message.conversation.counterpartyEmail,
        subject: message.conversation.subject,
        from: message.conversation.emailAccount.emailAddress,
        providerMessageId: message.providerMessageId,
        emailMessageId: message.id,
      };
    }
    const body = (typeof payload.body === 'string' && payload.body.trim()) || message.draftBody || '';
    if (!body.trim()) throw Errors.unprocessable('The email draft is empty. Save a draft body before sending.', 'EMPTY_EMAIL_DRAFT');
    const account = message.conversation.emailAccount;
    const to = message.conversation.counterpartyEmail;
    const subject = /^re:/i.test(message.conversation.subject) ? message.conversation.subject : `Re: ${message.conversation.subject}`;
    const sent = await sendViaEmailAccount(deps, account, { to, subject, body, inReplyTo: message.providerMessageId ?? undefined });
    const now = new Date();
    await deps.prisma.$transaction(async (tx) => {
      await tx.emailMessage.update({
        where: { id: message.id },
        data: { draftStatus: 'SENT', draftBody: body, sentAt: now, approvedById: tenant.actorId, requiresAction: false },
      });
      await tx.emailMessage.create({
        data: {
          conversationId: message.conversationId,
          emailAccountId: account.id,
          providerMessageId: sent.providerMessageId,
          direction: 'OUTBOUND',
          fromAddress: account.emailAddress,
          toAddresses: [to],
          ccAddresses: [],
          subject,
          snippet: body.slice(0, 180),
          bodyText: body,
          receivedAt: now,
          classification: 'OTHER',
          requiresAction: false,
          draftStatus: 'SENT',
          approvedById: tenant.actorId,
          sentAt: now,
        },
      });
      await tx.conversation.update({ where: { id: message.conversationId }, data: { lastMessageAt: now } });
      await recordAudit(tx, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: 'USER',
        actorId: tenant.actorId,
        action: 'email.sent',
        entityType: 'EmailMessage',
        entityId: message.id,
        after: { to, subject, approvalRequestId: approvalRequestId ?? null, providerMessageId: sent.providerMessageId },
      });
    });
    return { to, subject, from: account.emailAddress, providerMessageId: sent.providerMessageId, emailMessageId: message.id };
  }

  const to = typeof payload.to === 'string' ? payload.to.trim() : '';
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  const body = typeof payload.body === 'string' ? payload.body.trim() : '';
  if (!to || !subject || !body) {
    throw Errors.unprocessable('Approval payload must include emailMessageId or to, subject and body', 'INVALID_APPROVAL_PAYLOAD');
  }
  const account = await deps.prisma.emailAccount.findFirst({
    where: { organizationId: tenant.organizationId, status: 'CONNECTED' },
    orderBy: { createdAt: 'asc' },
  });
  if (!account) {
    throw Errors.unprocessable('No connected email account is available to send this message. Connect Gmail or Outlook in Communications first.', 'EMAIL_NOT_CONNECTED');
  }
  const sent = await sendViaEmailAccount(deps, account, { to, subject, body });
  const now = new Date();
  const created = await deps.prisma.$transaction(async (tx) => {
    let conversation = await tx.conversation.findFirst({
      where: { businessId: tenant.businessId, emailAccountId: account.id, counterpartyEmail: to.toLowerCase() },
    });
    if (!conversation) {
      const customer = await tx.customer.findFirst({ where: { businessId: tenant.businessId, email: to.toLowerCase() } });
      conversation = await tx.conversation.create({
        data: {
          businessId: tenant.businessId,
          emailAccountId: account.id,
          subject,
          counterpartyEmail: to.toLowerCase(),
          customerId: customer?.id ?? null,
          status: 'OPEN',
          lastMessageAt: now,
        },
      });
    }
    const message = await tx.emailMessage.create({
      data: {
        conversationId: conversation.id,
        emailAccountId: account.id,
        providerMessageId: sent.providerMessageId,
        direction: 'OUTBOUND',
        fromAddress: account.emailAddress,
        toAddresses: [to.toLowerCase()],
        ccAddresses: [],
        subject,
        snippet: body.slice(0, 180),
        bodyText: body,
        receivedAt: now,
        classification: 'OTHER',
        requiresAction: false,
        draftStatus: 'SENT',
        approvedById: tenant.actorId,
        sentAt: now,
      },
    });
    await tx.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: now } });
    await recordAudit(tx, {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      actorType: 'USER',
      actorId: tenant.actorId,
      action: 'email.sent',
      entityType: 'EmailMessage',
      entityId: message.id,
      after: { to, subject, approvalRequestId: approvalRequestId ?? null, providerMessageId: sent.providerMessageId },
    });
    return message;
  });
  return { to, subject, from: account.emailAddress, providerMessageId: sent.providerMessageId, emailMessageId: created.id };
}

