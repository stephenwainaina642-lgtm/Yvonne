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

  return router;
}
