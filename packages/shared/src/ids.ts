import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function newId(prefix?: string): string {
  const raw = randomBytes(12).toString('base64url');
  return prefix ? `${prefix}_${raw}` : raw;
}

/** Generate a cryptographically random opaque token (URL-safe). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function generateNumericCode(length = 6): string {
  const max = 10 ** length;
  return String(randomBytes(4).readUInt32BE(0) % max).padStart(length, '0');
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function tokenDisplayPrefix(token: string, length = 10): string {
  return token.slice(0, length);
}

export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}
