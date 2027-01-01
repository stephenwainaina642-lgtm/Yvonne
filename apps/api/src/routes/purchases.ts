import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@yvonne/database';
import { Errors, dec } from '@yvonne/shared';
import {
  billListQuerySchema,
  createBillSchema,
  createSupplierSchema,
  idSchema,
  paginationSchema,
  recordSupplierPaymentSchema,
  updateSupplierSchema,
} from '@yvonne/validation';
import { recordAudit } from '../lib/audit';
import { pageMeta, parse, skipTake } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { reverseJournalEntry } from '../services/accounting';
import { createBill, enterBill, recordSupplierPayment } from '../services/purchases';

export function createPurchasesRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Suppliers ──────────────────────────────────────────────────────────────

  router.get(
    '/suppliers',
    requirePermission('suppliers:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(
        paginationSchema.extend({ search: z.string().trim().max(120).optional(), active: z.enum(['true', 'false']).optional() }),
        req.query,
      );
      const where: Prisma.SupplierWhereInput = {
        businessId: tenant.businessId,
        ...(query.active ? { isActive: query.active === 'true' } : {}),
        ...(query.search
          ? { OR: [{ name: { contains: query.search, mode: 'insensitive' } }, { email: { contains: query.search, mode: 'insensitive' } }] }
          : {}),
      };
      const [total, suppliers] = await Promise.all([
        deps.prisma.supplier.count({ where }),
        deps.prisma.supplier.findMany({ where, orderBy: { name: 'asc' }, ...skipTake(query.page, query.pageSize) }),
      ]);
      res.json({ data: { suppliers }, meta: pageMeta(total, query.page, query.pageSize) });
    }),
  );

  router.post(
    '/suppliers',
    requirePermission('suppliers:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createSupplierSchema, req.body);
      const supplier = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.supplier.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            name: input.name,
            email: input.email ?? null,
            phone: input.phone ?? null,
            address: input.address ?? null,
            taxId: input.taxId ?? null,
            currency: input.currency ?? null,
            bankDetailsMasked: input.bankDetailsMasked ?? null,
            paymentTermsDays: input.paymentTermsDays,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'supplier.created',
          entityType: 'Supplier',
          entityId: created.id,
          after: { name: created.name, email: created.email, currency: created.currency },
        });
        return created;
      });
      res.status(201).json({ data: { supplier } });
    }),
  );

  router.get(
    '/suppliers/:supplierId',
    requirePermission('suppliers:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const supplier = await deps.prisma.supplier.findFirst({
        where: { id: idSchema.parse(req.params.supplierId), businessId: tenant.businessId },
        include: {
          bills: { orderBy: { issueDate: 'desc' }, take: 20, select: { id: true, billNumber: true, issueDate: true, dueDate: true, total: true, amountPaid: true, status: true, currency: true } },
        },
      });
      if (!supplier) throw Errors.notFound('Supplier');
      res.json({ data: { supplier } });
    }),
  );

  router.patch(
    '/suppliers/:supplierId',
    requirePermission('suppliers:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const supplierId = idSchema.parse(req.params.supplierId);
      const input = parse(updateSupplierSchema, req.body);
      const existing = await deps.prisma.supplier.findFirst({ where: { id: supplierId, businessId: tenant.businessId } });
      if (!existing) throw Errors.notFound('Supplier');
      // Changing bank details is a class C action: it must go through an approval request, not a direct edit.
      if (input.bankDetailsMasked !== undefined && input.bankDetailsMasked !== existing.bankDetailsMasked) {
        throw Errors.unprocessable(
          'Changing supplier bank details requires human approval (class C action "supplier.change_bank_details"). Submit a request through the approvals workflow.',
          'APPROVAL_REQUIRED',
        );
      }
      const supplier = await deps.prisma.$transaction(async (tx) => {
        const updated = await tx.supplier.update({ where: { id: existing.id }, data: input });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'supplier.updated',
          entityType: 'Supplier',
          entityId: existing.id,
          before: { name: existing.name, email: existing.email, isActive: existing.isActive },
          after: input,
        });
        return updated;
      });
      res.json({ data: { supplier } });
    }),
  );

  // ── Bills ──────────────────────────────────────────────────────────────────

  router.get(
    '/bills',
    requirePermission('bills:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(billListQuerySchema, req.query);
      const where: Prisma.BillWhereInput = {
        businessId: tenant.businessId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.supplierId ? { supplierId: query.supplierId } : {}),
        ...(query.search
          ? {
              OR: [
                { billNumber: { contains: query.search, mode: 'insensitive' } },
                { supplierInvoiceNumber: { contains: query.search, mode: 'insensitive' } },
                { supplier: { name: { contains: query.search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      };
      const [total, bills] = await Promise.all([
        deps.prisma.bill.count({ where }),
        deps.prisma.bill.findMany({
          where,
          include: { supplier: { select: { id: true, name: true, email: true } } },
          orderBy: [{ issueDate: query.order }, { billNumber: query.order }],
          ...skipTake(query.page, query.pageSize),
        }),
      ]);
      res.json({
        data: {
          bills: bills.map((b) => ({
            ...b,
            outstanding: dec(b.total).minus(dec(b.amountPaid)).toFixed(4),
            overdue: b.dueDate.getTime() < new Date(`${tenant.today}T00:00:00.000Z`).getTime() && dec(b.total).gt(dec(b.amountPaid)) && ['ENTERED', 'PARTIALLY_PAID'].includes(b.status),
          })),
        },
        meta: pageMeta(total, query.page, query.pageSize),
      });
    }),
  );

  router.get(
    '/bills/:billId',
    requirePermission('bills:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const bill = await deps.prisma.bill.findFirst({
        where: { id: idSchema.parse(req.params.billId), businessId: tenant.businessId },
        include: {
          supplier: true,
          lines: { include: { account: { select: { id: true, code: true, name: true } } }, orderBy: { sortOrder: 'asc' } },
          payments: { orderBy: { date: 'desc' } },
        },
      });
      if (!bill) throw Errors.notFound('Bill');
      res.json({ data: { bill: { ...bill, outstanding: dec(bill.total).minus(dec(bill.amountPaid)).toFixed(4) } } });
    }),
  );

  router.post(
    '/bills',
    requirePermission('bills:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createBillSchema, req.body);
      if (input.currency && input.currency !== tenant.baseCurrency && input.exchangeRate === '1') {
        throw Errors.unprocessable(
          `Bill in ${input.currency} requires an explicit exchangeRate to ${tenant.baseCurrency}`,
          'EXCHANGE_RATE_REQUIRED',
        );
      }
      const bill = await deps.prisma.$transaction((tx) =>
        createBill(tx, tenant, {
          supplierId: input.supplierId,
          billNumber: input.billNumber,
          supplierInvoiceNumber: input.supplierInvoiceNumber,
          issueDate: input.issueDate,
          dueDate: input.dueDate,
          currency: input.currency,
          exchangeRate: input.exchangeRate,
          lines: input.lines,
          notes: input.notes,
          documentId: input.documentId,
          saveAsDraft: input.saveAsDraft,
          idempotencyKey: input.idempotencyKey,
        }),
      );
      res.status(201).json({
        data: {
          bill,
          ...(input.saveAsDraft ? {} : { note: 'Bill entered and posted: Dr Expense/Asset and Dr Input VAT (if any), Cr Accounts Payable.' }),
        },
      });
    }),
  );

  router.post(
    '/bills/:billId/enter',
    requirePermission('bills:update'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const billId = idSchema.parse(req.params.billId);
      const bill = await deps.prisma.$transaction((tx) => enterBill(tx, tenant, billId));
      res.json({ data: { bill, note: 'Bill entered and posted to the ledger.' } });
    }),
  );

  router.post(
    '/bills/:billId/void',
    requirePermission('bills:void'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const billId = idSchema.parse(req.params.billId);
      const reason = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {}).reason;
      const bill = await deps.prisma.bill.findFirst({ where: { id: billId, businessId: tenant.businessId } });
      if (!bill) throw Errors.notFound('Bill');
      if (bill.status === 'VOID') throw Errors.conflict('Bill is already void', { code: 'INVALID_STATE' });
      if (bill.status === 'PAID' || dec(bill.amountPaid).gt(0)) {
        throw Errors.conflict('A bill with recorded payments cannot be voided. Use a debit note or supplier refund instead.', {
          code: 'BILL_HAS_PAYMENTS',
        });
      }
      const result = await deps.prisma.$transaction(async (tx) => {
        let reversal = null;
        if (bill.journalEntryId) {
          const out = await reverseJournalEntry(tx, tenant, {
            journalId: bill.journalEntryId,
            date: tenant.today,
            reason: `Void bill ${bill.billNumber}: ${reason}`,
            idempotencyKey: `void-bill:${bill.id}`,
          });
          reversal = out.reversal;
        }
        const updated = await tx.bill.update({
          where: { id: bill.id },
          data: { status: 'VOID', notes: bill.notes ? `${bill.notes}\nVoided: ${reason}` : `Voided: ${reason}` },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'bill.voided',
          entityType: 'Bill',
          entityId: bill.id,
          before: { status: bill.status },
          after: { status: 'VOID', reason, reversalEntryId: reversal?.id ?? null },
        });
        return { updated, reversal };
      });
      res.json({ data: { bill: result.updated, reversalJournal: result.reversal } });
    }),
  );

  // ── Supplier payments ──────────────────────────────────────────────────────

  router.get(
    '/supplier-payments',
    requirePermission('payments:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(paginationSchema.extend({ billId: idSchema.optional() }), req.query);
      const where: Prisma.SupplierPaymentWhereInput = {
        businessId: tenant.businessId,
        ...(query.billId ? { billId: query.billId } : {}),
      };
      const [total, payments] = await Promise.all([
        deps.prisma.supplierPayment.count({ where }),
        deps.prisma.supplierPayment.findMany({
          where,
          include: {
            supplier: { select: { id: true, name: true } },
            bill: { select: { id: true, billNumber: true, status: true, total: true, amountPaid: true } },
          },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
          ...skipTake(query.page, query.pageSize),
        }),
      ]);
      res.json({ data: { payments }, meta: pageMeta(total, query.page, query.pageSize) });
    }),
  );

  const recordPayment = asyncHandler(async (req: Request, res: Response) => {
    const tenant = getTenant(req);
    const input = parse(recordSupplierPaymentSchema, req.body);
    const billId = req.params.billId ? idSchema.parse(req.params.billId) : input.billId;
    const payment = await deps.prisma.$transaction((tx) =>
      recordSupplierPayment(tx, tenant, {
        billId,
        amount: input.amount,
        date: input.date,
        method: input.method,
        reference: input.reference,
        bankAccountId: input.bankAccountId,
        paymentAccountId: input.paymentAccountId,
        idempotencyKey: input.idempotencyKey,
      }),
    );
    const bill = payment.billId
      ? await deps.prisma.bill.findUnique({ where: { id: payment.billId }, select: { id: true, billNumber: true, status: true, amountPaid: true, total: true } })
      : null;
    res.status(201).json({ data: { payment, bill } });
  });
  router.post('/supplier-payments', requirePermission('payments:create'), recordPayment);
  router.post('/bills/:billId/payments', requirePermission('payments:create'), recordPayment);

  return router;
}

export { recordSupplierPayment };
