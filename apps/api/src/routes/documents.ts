import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Errors } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import { parse as validateBody } from '../lib/http';
import { asyncHandler } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { getTenant } from '../middleware/tenant';
import type { AppDeps } from '../types';
import { buildStorageKey, readStoredObject, writeStoredObject } from '../services/storage';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

const ALLOWED_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/csv',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export function createDocumentsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/',
    requirePermission('documents:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const documents = await deps.prisma.document.findMany({
        where: { businessId: tenant.businessId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true, type: true, status: true, fileName: true, mimeType: true, sizeBytes: true,
          uploadedById: true, supplierId: true, customerId: true, createdAt: true,
        },
      });
      res.json({ data: documents });
    }),
  );

  router.post(
    '/',
    requirePermission('documents:upload'),
    upload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const file = (req as Request & { file?: { originalname: string; mimetype: string; size: number; buffer: Buffer } }).file;
      if (!file) throw Errors.validation('A file is required (field name: file)');
      if (!ALLOWED_MIME.has(file.mimetype)) {
        throw Errors.validation(`Unsupported file type: ${file.mimetype}`);
      }
      const input = validateBody(
        z.object({
          type: z.enum(['SUPPLIER_INVOICE', 'RECEIPT', 'BANK_STATEMENT', 'CUSTOMER_INVOICE', 'PURCHASE_ORDER', 'CREDIT_NOTE', 'PAYROLL', 'SUPPLIER_STATEMENT', 'OTHER']).default('OTHER'),
        }),
        req.body ?? {},
      );
      const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
      const checksum = createHash('sha256').update(buffer).digest('hex');
      const ext = path.extname(file.originalname || '').slice(0, 10);
      const storageKey = buildStorageKey(tenant.businessId, checksum, ext);
      const storageRoot = deps.config.storageLocalPath || path.resolve(process.cwd(), 'storage');
      await writeStoredObject(storageRoot, storageKey, buffer);

      const doc = await deps.prisma.$transaction(async (tx) => {
        const created = await tx.document.create({
          data: {
            organizationId: tenant.organizationId,
            businessId: tenant.businessId,
            type: input.type,
            status: 'UPLOADED',
            fileName: file.originalname || `upload${ext}`,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storageKey,
            checksumSha256: checksum,
            uploadedById: tenant.userId ?? null,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'document.uploaded',
          entityType: 'Document',
          entityId: created.id,
          after: { fileName: created.fileName, mimeType: created.mimeType, sizeBytes: created.sizeBytes, type: created.type },
        });
        return created;
      });

      res.status(201).json({ data: { document: doc } });
    }),
  );

  router.get(
    '/:id',
    requirePermission('documents:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const doc = await deps.prisma.document.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!doc) throw Errors.notFound('Document');
      res.json({ data: { document: doc } });
    }),
  );

  router.get(
    '/:id/content',
    requirePermission('documents:read'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const doc = await deps.prisma.document.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!doc) throw Errors.notFound('Document');
      const storageRoot = deps.config.storageLocalPath || path.resolve(process.cwd(), 'storage');
      const data = await readStoredObject(storageRoot, doc.storageKey);
      res.setHeader('Content-Type', doc.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${doc.fileName.replace(/"/g, '')}"`);
      res.send(data);
    }),
  );

  router.post(
    '/:id/extract',
    requirePermission('documents:verify'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const doc = await deps.prisma.document.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!doc) throw Errors.notFound('Document');
      const provider = process.env.DOCUMENT_EXTRACTION_PROVIDER?.trim();
      if (!provider) {
        throw Errors.notConfigured('Document extraction provider (set DOCUMENT_EXTRACTION_PROVIDER and provider credentials)');
      }
      // Provider is named but no live adapter is wired in this build.
      throw Errors.notConfigured(`Document extraction provider "${provider}" adapter`);
    }),
  );

  router.post(
    '/:id/review',
    requirePermission('documents:verify'),
    asyncHandler(async (req: Request, res: Response) => {
      const tenant = getTenant(req);
      const id = z.string().cuid().parse(req.params.id);
      const input = validateBody(z.object({
        status: z.enum(['UPLOADED', 'SCANNING', 'EXTRACTING', 'NEEDS_REVIEW', 'VERIFIED', 'REJECTED', 'ARCHIVED']).default('VERIFIED'),
        reviewNotes: z.string().trim().max(2000).optional(),
      }), req.body ?? {});
      const existing = await deps.prisma.document.findFirst({ where: { id, businessId: tenant.businessId } });
      if (!existing) throw Errors.notFound('Document');
      const doc = await deps.prisma.$transaction(async (tx) => {
        const updated = await tx.document.update({
          where: { id: existing.id },
          data: {
            status: input.status,
            reviewNotes: input.reviewNotes ?? existing.reviewNotes,
            verifiedById: input.status === 'VERIFIED' ? (tenant.userId ?? null) : existing.verifiedById,
            verifiedAt: input.status === 'VERIFIED' ? new Date() : existing.verifiedAt,
          },
        });
        await recordAudit(tx, {
          organizationId: tenant.organizationId,
          businessId: tenant.businessId,
          actorType: tenant.actorType,
          actorId: tenant.actorId,
          action: 'document.reviewed',
          entityType: 'Document',
          entityId: updated.id,
          before: { status: existing.status },
          after: { status: updated.status, reviewNotes: updated.reviewNotes },
        });
        return updated;
      });
      res.json({ data: { document: doc } });
    }),
  );

  return router;
}
