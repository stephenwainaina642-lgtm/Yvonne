import { createHmac, timingSafeEqual } from 'node:crypto';

/** Compute HMAC-SHA256 hex digest of a raw request body. */
export function hmacSha256Hex(secret: string, payload: string | Buffer): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const ab = Buffer.from(a.toLowerCase(), 'hex');
  const bb = Buffer.from(b.toLowerCase(), 'hex');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Signature header format used for Yvonne webhooks (Stripe-style):
 *   t=<unix seconds>,v1=<hex hmac of `${t}.${rawBody}`>
 * The timestamp is part of the signed payload so a captured request cannot be
 * replayed after the tolerance window.
 */
export function signWebhookPayload(
  secret: string,
  rawBody: string | Buffer,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const signed = `${timestampSeconds}.${body}`;
  return `t=${timestampSeconds},v1=${hmacSha256Hex(secret, signed)}`;
}

export interface VerifySignatureParams {
  secret: string;
  rawBody: string | Buffer;
  header: string | undefined | null;
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export interface VerifySignatureResult {
  valid: boolean;
  reason?: 'MISSING_SIGNATURE' | 'MALFORMED_SIGNATURE' | 'TIMESTAMP_OUT_OF_RANGE' | 'SIGNATURE_MISMATCH';
}

/**
 * Verify a `t=...,v1=...` signed webhook header. Also accepts a bare hex
 * HMAC-SHA256 of the raw body (without replay protection) for legacy senders.
 */
export function verifyWebhookSignature(params: VerifySignatureParams): VerifySignatureResult {
  const header = params.header?.trim();
  if (!header) return { valid: false, reason: 'MISSING_SIGNATURE' };
  const body = typeof params.rawBody === 'string' ? params.rawBody : params.rawBody.toString('utf8');

  const parts = header.split(',').map((p) => p.trim());
  const timestampPart = parts.find((p) => p.startsWith('t='));
  const signatureParts = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));

  if (timestampPart && signatureParts.length > 0) {
    const timestamp = Number(timestampPart.slice(2));
    const tolerance = params.toleranceSeconds ?? 300;
    const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isInteger(timestamp) || Math.abs(now - timestamp) > tolerance) {
      return { valid: false, reason: 'TIMESTAMP_OUT_OF_RANGE' };
    }
    const expected = hmacSha256Hex(params.secret, `${timestamp}.${body}`);
    const matched = signatureParts.some((candidate) => safeEqualHex(candidate, expected));
    return matched ? { valid: true } : { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  // Legacy formats: `sha256=<hex>` or bare hex digest of the raw body.
  let candidate: string | null = null;
  if (parts.length === 1) {
    const only = parts[0]!;
    if (/^sha256=/i.test(only)) candidate = only.slice(7);
    else if (!only.includes('=')) candidate = only;
  }
  if (!candidate || !/^[0-9a-f]{64}$/i.test(candidate)) {
    return { valid: false, reason: 'MALFORMED_SIGNATURE' };
  }
  const expected = hmacSha256Hex(params.secret, body);
  return safeEqualHex(candidate, expected) ? { valid: true } : { valid: false, reason: 'SIGNATURE_MISMATCH' };
}
