import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Errors } from '@yvonne/shared';

/**
 * Local filesystem storage driver. Keys are server-generated (`documents/<businessId>/<sha256>.<ext>`)
 * and validated to stay inside the configured storage root.
 */
export function buildStorageKey(businessId: string, checksum: string, extension: string): string {
  const safeExt = /^\.[a-z0-9]{1,8}$/i.test(extension) ? extension.toLowerCase() : '';
  return `documents/${businessId}/${checksum}${safeExt}`;
}

function resolveKey(root: string, key: string): string {
  const normalized = path.normalize(key).replace(/^([/\\])+/, '');
  const full = path.resolve(root, normalized);
  const relative = path.relative(path.resolve(root), full);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw Errors.forbidden('Invalid storage key');
  }
  return full;
}

export async function writeStoredObject(root: string, key: string, data: Buffer): Promise<void> {
  const full = resolveKey(root, key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data);
}

export async function readStoredObject(root: string, key: string): Promise<Buffer> {
  const full = resolveKey(root, key);
  try {
    return await readFile(full);
  } catch {
    throw Errors.notFound('Stored document');
  }
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function newWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}
