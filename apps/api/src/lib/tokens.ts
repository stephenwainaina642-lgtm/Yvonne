import { SignJWT, jwtVerify } from 'jose';
import { createHash } from 'node:crypto';
import { generateToken, timingSafeEqualStrings } from '@yvonne/shared';

export const SESSION_COOKIE = 'yvonne_session';
export const CSRF_COOKIE = 'yvonne_csrf';
export const CSRF_HEADER = 'x-csrf-token';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface SessionTokenPayload {
  userId: string;
  sessionId: string;
  organizationId: string;
}

export async function signSessionToken(
  payload: SessionTokenPayload,
  secret: string,
  expiresIn: string | number,
): Promise<string> {
  return new SignJWT({ sid: payload.sessionId, org: payload.organizationId })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

export async function verifySessionToken(
  token: string,
  secret: string,
): Promise<SessionTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || typeof payload.org !== 'string') {
      return null;
    }
    return { userId: payload.sub, sessionId: payload.sid, organizationId: payload.org };
  } catch {
    return null;
  }
}

/** Create an opaque API token. Returns the plaintext (shown once) and its stored hash. */
export function createApiTokenValue(): { token: string; tokenHash: string; tokenPrefix: string } {
  const token = `yv_live_${generateToken(32)}`;
  return { token, tokenHash: hashToken(token), tokenPrefix: token.slice(0, 16) };
}

export function isApiTokenFormat(value: string): boolean {
  return value.startsWith('yv_live_') && value.length > 20;
}

export function csrfTokensMatch(cookieValue: string | undefined, headerValue: string | undefined): boolean {
  if (!cookieValue || !headerValue) return false;
  return timingSafeEqualStrings(cookieValue, headerValue);
}
