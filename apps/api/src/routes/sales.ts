import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@yvonne/database';
import { Errors, dec } from '@yvonne/shared';
import {
  createCustomerSchema,
  createInvoiceSchema,
  dateOnlySchema,
  idSchema,
  invoiceListQuerySchema,
  paginationSchema,
  recordCustomerPaymentSchema,
  updateCustomerSchema,
} from '@yvonne/validation';
import { recordAudit } from '../lib/audit';
import { pageMeta, parse, skipTake } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { reverseJournalEntry } from '../services/accounting';
import { createInvoice, issueInvoice, recordCustomerPayment } from '../services/sales';

export function createSalesRouter(deps: AppDeps): Router {
  const router = Router();

  // ── Customers ──────────────────────────────────────────────────────────────

  router.get(
    '/customers',
    requirePermission('customers:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(
        paginationSchema.extend({
          search: z.string().trim().max(120).optional(),
          active: z.enum(['true', 'false']).optional(),
        }),
        req.query,
      );
      const where: Prisma.CustomerWhereInput = {
        businessId: tenant.businessId,
        ...(query.active ? { isActive: query.active === 'true' } : {}),
        ...(query.search
          ? { OR: [{ name: { contains: query.search, mode: 'insensitive' } }, { email: { contains: query.search, mode: 'insensitive' } }] }
          : {}),
      };
      const [total, customers] = await Promise.all([
        deps.prisma.customer.count({ where }),
        deps.prisma.customer.findMany({ where, orderBy: { name: 'asc' }, ...skipTake(query.page, query.pageSize) }),
      ]);
      res.json({ data: { customers }, meta: pageMeta(total, query.page, query.pageSize) });
    }),
  );

  router.post(
    '/customers',
    requirePermission('customers:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createCustomerSchema, req.body);
      const customer = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.customer.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            name: input.name,
            email: input.email ?? null,
            phone: input.phone ?? null,
            address: input.address ?? null,
            taxId: input.taxId ?? null,
            currency: input.currency ?? null,
            creditLimit: input.creditLimit ?? null,
            paymentTermsDays: input.paymentTermsDays,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'customer.created',
          entityType: 'Customer',
          entityId: created.id,
          after: { name: created.name, email: created.email, currency: created.currency },
        });
        return created;
      });
      res.status(201).json({ data: { customer } });
    }),
  );

  router.get(
    '/customers/:customerId',
    requirePermission('customers:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const customer = await deps.prisma.customer.findFirst({
        where: { id: idSchema.parse(req.params.customerId), businessId: tenant.businessId },
        include: {
          invoices: { orderBy: { issueDate: 'desc' }, take: 20, select: { id: true, invoiceNumber: true, issueDate: true, dueDate: true, total: true, amountPaid: true, status: true, currency: true } },
        },
      });
      if (!customer) throw Errors.notFound('Customer');
      res.json({ data: { customer } });
    }),
  );

  router.patch(
    '/customers/:customerId',
    requirePermission('customers:manage'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const customerId = idSchema.parse(req.params.customerId);
      const input = parse(updateCustomerSchema, req.body);
      const existing = await deps.prisma.customer.findFirst({ where: { id: customerId, businessId: tenant.businessId } });
      if (!existing) throw Errors.notFound('Customer');
      const customer = await deps.prisma.$transaction(async (tx) => {
        const updated = await tx.customer.update({ where: { id: existing.id }, data: input });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'customer.updated',
          entityType: 'Customer',
          entityId: existing.id,
          before: { name: existing.name, email: existing.email, isActive: existing.isActive },
          after: input,
        });
        return updated;
      });
      res.json({ data: { customer } });
    }),
  );

  // ── Invoices ───────────────────────────────────────────────────────────────

  router.get(
    '/invoices',
    requirePermission('invoices:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(invoiceListQuerySchema, req.query);
      const where: Prisma.InvoiceWhereInput = {
        businessId: tenant.businessId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(query.search
          ? {
              OR: [
                { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
                { customer: { name: { contains: query.search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      };
      const [total, invoices] = await Promise.all([
        deps.prisma.invoice.count({ where }),
        deps.prisma.invoice.findMany({
          where,
          include: { customer: { select: { id: true, name: true, email: true } } },
          orderBy: [{ issueDate: query.order }, { invoiceNumber: query.order }],
          ...skipTake(query.page, query.pageSize),
        }),
      ]);
      res.json({
        data: {
          invoices: invoices.map((i) => ({
            ...i,
            outstanding: dec(i.total).minus(dec(i.amountPaid)).toFixed(4),
            overdue: i.dueDate.getTime() < new Date(`${tenant.today}T00:00:00.000Z`).getTime() && dec(i.total).gt(dec(i.amountPaid)) && ['ISSUED', 'PARTIALLY_PAID'].includes(i.status),
          })),
        },
        meta: pageMeta(total, query.page, query.pageSize),
      });
    }),
  );

  router.get(
    '/invoices/:invoiceId',
    requirePermission('invoices:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const invoice = await deps.prisma.invoice.findFirst({
        where: { id: idSchema.parse(req.params.invoiceId), businessId: tenant.businessId },
        include: {
          customer: true,
          lines: { include: { account: { select: { id: true, code: true, name: true } } }, orderBy: { sortOrder: 'asc' } },
          payments: { orderBy: { date: 'desc' } },
        },
      });
      if (!invoice) throw Errors.notFound('Invoice');
      res.json({
        data: {
          invoice: { ...invoice, outstanding: dec(invoice.total).minus(dec(invoice.amountPaid)).toFixed(4) },
        },
      });
    }),
  );

  router.post(
    '/invoices',
    requirePermission('invoices:create'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const input = parse(createInvoiceSchema, req.body);
      if (input.currency && input.currency !== tenant.baseCurrency && input.exchangeRate === '1') {
        throw Errors.unprocessable(
          `Invoice in ${input.currency} requires an explicit exchangeRate to ${tenant.baseCurrency}`,
          'EXCHANGE_RATE_REQUIRED',
        );
      }
      const invoice = await deps.prisma.$transaction((tx) =>
        createInvoice(tx, tenant, {
          customerId: input.customerId,
          invoiceNumber: input.invoiceNumber,
          issueDate: input.issueDate,
          dueDate: input.dueDate,
          currency: input.currency,
          exchangeRate: input.exchangeRate,
          lines: input.lines,
          notes: input.notes,
          saveAsDraft: input.saveAsDraft,
          idempotencyKey: input.idempotencyKey,
        }),
      );
      res.status(201).json({
        data: {
          invoice,
          ...(input.saveAsDraft ? {} : { note: 'Invoice issued and posted: Dr Accounts Receivable, Cr Revenue and Cr Output VAT (if any).' }),
        },
      });
    }),
  );

  router.post(
    '/invoices/:invoiceId/issue',
    requirePermission('invoices:update'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const invoiceId = idSchema.parse(req.params.invoiceId);
      const invoice = await deps.prisma.$transaction((tx) => issueInvoice(tx, tenant, invoiceId));
      res.json({ data: { invoice, note: 'Invoice issued and posted to the ledger.' } });
    }),
  );

  router.post(
    '/invoices/:invoiceId/void',
    requirePermission('invoices:void'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const invoiceId = idSchema.parse(req.params.invoiceId);
      const reason = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {}).reason;
      const invoice = await deps.prisma.invoice.findFirst({ where: { id: invoiceId, businessId: tenant.businessId }, include: { customer: true } });
      if (!invoice) throw Errors.notFound('Invoice');
      if (invoice.status === 'VOID') throw Errors.conflict('Invoice is already void', { code: 'INVALID_STATE' });
      if (invoice.status === 'PAID' || dec(invoice.amountPaid).gt(0)) {
        throw Errors.conflict('An invoice that has received payments cannot be voided. Issue a credit note or refund instead.', {
          code: 'INVOICE_HAS_PAYMENTS',
        });
      }
      const result = await deps.prisma.$transaction(async (tx) => {
        let reversal = null;
        if (invoice.journalEntryId) {
          const out = await reverseJournalEntry(tx, tenant, {
            journalId: invoice.journalEntryId,
            date: tenant.today,
            reason: `Void invoice ${invoice.invoiceNumber}: ${reason}`,
            idempotencyKey: `void-invoice:${invoice.id}`,
          });
          reversal = out.reversal;
        }
        const updated = await tx.invoice.update({
          where: { id: invoice.id },
          data: { status: 'VOID', notes: invoice.notes ? `${invoice.notes}\nVoided: ${reason}` : `Voided: ${reason}` },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'invoice.voided',
          entityType: 'Invoice',
          entityId: invoice.id,
          before: { status: invoice.status },
          after: { status: 'VOID', reason, reversalEntryId: reversal?.id ?? null },
        });
        return { updated, reversal };
      });
      res.json({ data: { invoice: result.updated, reversalJournal: result.reversal } });
    }),
  );

  // ── Customer payments ──────────────────────────────────────────────────────

  router.get(
    '/customer-payments',
    requirePermission('payments:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const query = parse(paginationSchema.extend({ invoiceId: idSchema.optional() }), req.query);
      const where: Prisma.CustomerPaymentWhereInput = {
        businessId: tenant.businessId,
        ...(query.invoiceId ? { invoiceId: query.invoiceId } : {}),
      };
      const [total, payments] = await Promise.all([
        deps.prisma.customerPayment.count({ where }),
        deps.prisma.customerPayment.findMany({
          where,
          include: {
            customer: { select: { id: true, name: true } },
            invoice: { select: { id: true, invoiceNumber: true, status: true, total: true, amountPaid: true } },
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
    const input = parse(recordCustomerPaymentSchema, req.body);
    const invoiceId = req.params.invoiceId ? idSchema.parse(req.params.invoiceId) : input.invoiceId;
    const payment = await deps.prisma.$transaction((tx) =>
      recordCustomerPayment(tx, tenant, {
        invoiceId,
        amount: input.amount,
        date: input.date,
        method: input.method,
        reference: input.reference,
        bankAccountId: input.bankAccountId,
        depositAccountId: input.depositAccountId,
        idempotencyKey: input.idempotencyKey,
      }),
    );
    const invoice = payment.invoiceId
      ? await deps.prisma.invoice.findUnique({ where: { id: payment.invoiceId }, select: { id: true, invoiceNumber: true, status: true, amountPaid: true, total: true } })
      : null;
    res.status(201).json({ data: { payment, invoice } });
  });
  router.post('/customer-payments', requirePermission('payments:create'), recordPayment);
  router.post('/invoices/:invoiceId/payments', requirePermission('payments:create'), recordPayment);

  return router;
}

export { dateOnlySchema };
