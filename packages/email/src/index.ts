import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export * from './classify';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/userinfo.email',
];

export const MICROSOFT_SCOPES = [
  'offline_access',
  'User.Read',
  'Mail.Read',
  'Mail.ReadWrite',
  'Mail.Send',
];

// ──────────────────────────── Secret encryption ──────────────────────────────

function loadKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) {
    throw new Error('ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  }
  return key;
}

/** Encrypt a secret with AES-256-GCM. Output format: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encryptSecret(plaintext: string, base64Key: string): string {
  const key = loadKey(base64Key);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptSecret(payload: string, base64Key: string): string {
  const key = loadKey(base64Key);
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted payload format');
  }
  const iv = Buffer.from(parts[1]!, 'base64url');
  const tag = Buffer.from(parts[2]!, 'base64url');
  const ciphertext = Buffer.from(parts[3]!, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

// ─────────────────────────────── OAuth state ─────────────────────────────────

export interface OAuthStatePayload {
  provider: 'gmail' | 'outlook';
  organizationId: string;
  userId: string;
  nonce: string;
  exp: number;
}

export function createOAuthState(payload: Omit<OAuthStatePayload, 'nonce' | 'exp'>, secret: string, ttlSeconds = 600): string {
  const full: OAuthStatePayload = {
    ...payload,
    nonce: randomBytes(12).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const data = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyOAuthState(token: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): OAuthStatePayload | null {
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expected = createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as OAuthStatePayload;
    if (typeof payload.exp !== 'number' || payload.exp < nowSeconds) return null;
    if (payload.provider !== 'gmail' && payload.provider !== 'outlook') return null;
    return payload;
  } catch {
    return null;
  }
}

// ────────────────────────────── OAuth URL builders ───────────────────────────

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tenantId?: string;
}

export function getGmailConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) return null;
  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI,
  };
}

export function getMicrosoftConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET || !env.MICROSOFT_REDIRECT_URI) return null;
  return {
    clientId: env.MICROSOFT_CLIENT_ID,
    clientSecret: env.MICROSOFT_CLIENT_SECRET,
    redirectUri: env.MICROSOFT_REDIRECT_URI,
    tenantId: env.MICROSOFT_TENANT_ID ?? 'common',
  };
}

export function buildGmailAuthUrl(config: OAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function buildMicrosoftAuthUrl(config: OAuthConfig, state: string): string {
  const tenant = encodeURIComponent(config.tenantId ?? 'common');
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    response_mode: 'query',
    scope: MICROSOFT_SCOPES.join(' '),
    state,
  });
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params.toString()}`;
}

export interface TokenEndpointRequest {
  url: string;
  body: Record<string, string>;
}

export function buildGmailTokenRequest(config: OAuthConfig, code: string): TokenEndpointRequest {
  return {
    url: 'https://oauth2.googleapis.com/token',
    body: {
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
    },
  };
}

export function buildMicrosoftTokenRequest(config: OAuthConfig, code: string): TokenEndpointRequest {
  const tenant = encodeURIComponent(config.tenantId ?? 'common');
  return {
    url: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    body: {
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
    },
  };
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
  tokenType?: string;
}

export function normalizeGmailTokens(raw: Record<string, unknown>): OAuthTokens {
  const expiresIn = typeof raw.expires_in === 'number' ? raw.expires_in : undefined;
  return {
    accessToken: String(raw.access_token ?? ''),
    refreshToken: raw.refresh_token ? String(raw.refresh_token) : undefined,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    scope: raw.scope ? String(raw.scope) : undefined,
    tokenType: raw.token_type ? String(raw.token_type) : undefined,
  };
}

export function normalizeMicrosoftTokens(raw: Record<string, unknown>): OAuthTokens {
  const expiresIn = typeof raw.expires_in === 'number' ? raw.expires_in : undefined;
  return {
    accessToken: String(raw.access_token ?? ''),
    refreshToken: raw.refresh_token ? String(raw.refresh_token) : undefined,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    scope: raw.scope ? String(raw.scope) : undefined,
    tokenType: raw.token_type ? String(raw.token_type) : undefined,
  };
}
