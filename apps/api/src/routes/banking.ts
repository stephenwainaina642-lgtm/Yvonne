import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';

export function createBankingRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/accounts',
    requirePermission('banking:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const accounts = await deps.prisma.bankAccount.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { name: 'asc' },
      });
      res.json({ data: accounts });
    }),
  );

  router.post(
    '/accounts',
    requirePermission('banking:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = validateBody(z.object({
        name: z.string().trim().min(1).max(120),
        bankName: z.string().trim().min(1).max(120),
        accountNumberMasked: z.string().trim().min(1).max(40),
        currency: z.string().trim().toUpperCase().length(3).default('KES'),
        glAccountId: z.string().cuid(),
        openingBalance: z.coerce.number().default(0),
      }), req.body);
      const gl = await deps.prisma.account.findFirst({ where: { id: input.glAccountId, businessId: tenant.businessId } });
      if (!gl) throw Errors.validation('glAccountId must reference an account in this business');
      const account = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.bankAccount.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            name: input.name,
            bankName: input.bankName,
            accountNumberMasked: input.accountNumberMasked,
            currency: input.currency,
            glAccountId: input.glAccountId,
            openingBalance: input.openingBalance,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'bank_account.created',
          entityType: 'BankAccount',
          entityId: created.id,
          after: { name: created.name, bankName: created.bankName, currency: created.currency },
        });
        return created;
      });
      res.status(201).json({ data: { account } });
    }),
  );

  router.get(
    '/transactions',
    requirePermission('banking:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const transactions = await deps.prisma.bankTransaction.findMany({
        where: { bankAccount: { businessId: tenant.businessId } },
        orderBy: { date: 'desc' },
        take: 100,
        include: { bankAccount: { select: { name: true, currency: true } } },
      });
      res.json({ data: transactions });
    }),
  );

  router.post(
    '/accounts/:accountId/import',
    requirePermission('banking:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const accountId = z.string().cuid().parse(req.params.accountId);
      const input = validateBody(z.object({
        rows: z.array(z.object({
          date: z.string().trim().min(1),
          description: z.string().trim().min(1).max(500),
          amount: z.coerce.number(),
          currency: z.string().trim().toUpperCase().length(3).optional(),
          reference: z.string().trim().max(120).optional(),
          externalId: z.string().trim().max(120).optional(),
        })).min(1).max(500),
      }), req.body);
      const account = await deps.prisma.bankAccount.findFirst({ where: { id: accountId, businessId: tenant.businessId } });
      if (!account) throw Errors.notFound('Bank account');

      let created = 0;
      for (const row of input.rows) {
        const date = new Date(row.date);
        if (Number.isNaN(date.getTime())) throw Errors.validation(`Invalid date: ${row.date}`);
        if (row.externalId) {
          const exists = await deps.prisma.bankTransaction.findFirst({ where: { bankAccountId: account.id, externalId: row.externalId } });
          if (exists) continue;
        }
        await deps.prisma.bankTransaction.create({
          data: {
            businessId: tenant.businessId,
            bankAccountId: account.id,
            date,
            description: row.description,
            amount: row.amount,
            currency: row.currency ?? account.currency,
            reference: row.reference ?? null,
            externalId: row.externalId ?? null,
            status: 'UNMATCHED',
          },
        });
        created++;
      }
      await recordAudit(deps.prisma, {
        organizationId: tenant.organizationId,
        businessId: tenant.businessId,
        actorType: tenant.actorType,
        actorId: tenant.actorId,
        action: 'bank_transactions.imported',
        entityType: 'BankAccount',
        entityId: account.id,
        after: { submitted: input.rows.length, created },
      });
      res.status(201).json({ data: { submitted: input.rows.length, created } });
    }),
  );

  router.patch(
    '/transactions/:id',
    requirePermission('banking:reconcile'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(z.object({
        status: z.enum(['UNMATCHED', 'MATCHED', 'RECONCILED', 'EXCLUDED']).optional(),
        matchedJournalEntryId: z.string().cuid().nullable().optional(),
      }), req.body);
      const existing = await deps.prisma.bankTransaction.findFirst({ where: { id, bankAccount: { businessId: tenant.businessId } } });
      if (!existing) throw Errors.notFound('Bank transaction');
      if (input.matchedJournalEntryId) {
        const je = await deps.prisma.journalEntry.findFirst({ where: { id: input.matchedJournalEntryId, businessId: tenant.businessId } });
        if (!je) throw Errors.validation('matchedJournalEntryId must reference a journal entry in this business');
      }
      const tx = await deps.prisma.$transaction(async (db) => {
        const updated = await db.bankTransaction.update({
          where: { id: existing.id },
          data: {
            ...(input.status ? { status: input.status } : {}),
            ...(input.matchedJournalEntryId !== undefined ? { matchedJournalEntryId: input.matchedJournalEntryId } : {}),
          },
        });
        await recordAudit(db, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'bank_transaction.updated',
          entityType: 'BankTransaction',
          entityId: updated.id,
          before: { status: existing.status, matchedJournalEntryId: existing.matchedJournalEntryId },
          after: { status: updated.status, matchedJournalEntryId: updated.matchedJournalEntryId },
        });
        return updated;
      });
      res.json({ data: { transaction: tx } });
    }),
  );

  return router;
}
