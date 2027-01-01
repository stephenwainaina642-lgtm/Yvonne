import { GMAIL_SCOPES, buildGmailAuthUrl, getGmailConfig, type OAuthConfig } from '@yvonne/email';

/**
 * Gmail REST adapter (Google API v1). All functions accept an injected fetch so
 * they can be tested without network access and so the API controls timeouts.
 */
export type FetchLike = typeof fetch;

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

export interface ParsedEmailAddress {
  address: string;
  name?: string;
}

export interface ParsedEmail {
  providerMessageId: string;
  threadId: string | null;
  subject: string;
  from: ParsedEmailAddress;
  to: string[];
  cc: string[];
  snippet: string;
  bodyText: string;
  receivedAt: Date;
  attachments: Array<{ fileName: string; mimeType: string; sizeBytes: number; attachmentId: string | null }>;
  labelIds: string[];
}

export interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
}

export interface GmailMessageResource {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

function header(part: GmailMessagePart | undefined, name: string): string {
  return part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

export function parseEmailAddressList(value: string): string[] {
  const matches = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

export function parseEmailAddress(value: string): ParsedEmailAddress {
  const address = parseEmailAddressList(value)[0] ?? value.trim().toLowerCase();
  const nameMatch = /^\s*"?([^"<]+?)"?\s*</.exec(value);
  return { address, name: nameMatch?.[1]?.trim() || undefined };
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectBodies(part: GmailMessagePart | undefined, out: { plain: string[]; html: string[]; attachments: ParsedEmail['attachments'] }) {
  if (!part) return;
  const mime = (part.mimeType ?? '').toLowerCase();
  if (part.filename && part.body?.attachmentId) {
    out.attachments.push({
      fileName: part.filename,
      mimeType: part.mimeType ?? 'application/octet-stream',
      sizeBytes: part.body.size ?? 0,
      attachmentId: part.body.attachmentId,
    });
  } else if (mime === 'text/plain' && part.body?.data) {
    out.plain.push(decodeBase64Url(part.body.data));
  } else if (mime === 'text/html' && part.body?.data) {
    out.html.push(decodeBase64Url(part.body.data));
  }
  for (const child of part.parts ?? []) collectBodies(child, out);
}

export function parseGmailMessage(message: GmailMessageResource): ParsedEmail {
  const payload = message.payload;
  const bodies = { plain: [] as string[], html: [] as string[], attachments: [] as ParsedEmail['attachments'] };
  collectBodies(payload, bodies);
  const bodyText = (bodies.plain.join('\n\n') || stripHtml(bodies.html.join('\n'))).trim();
  const internal = message.internalDate ? Number(message.internalDate) : Date.now();
  return {
    providerMessageId: message.id,
    threadId: message.threadId ?? null,
    subject: header(payload, 'subject') || '(no subject)',
    from: parseEmailAddress(header(payload, 'from')),
    to: parseEmailAddressList(header(payload, 'to')),
    cc: parseEmailAddressList(header(payload, 'cc')),
    snippet: message.snippet ?? bodyText.slice(0, 200),
    bodyText,
    receivedAt: new Date(Number.isFinite(internal) ? internal : Date.now()),
    attachments: bodies.attachments,
    labelIds: message.labelIds ?? [],
  };
}

async function gmailFetch<T>(
  accessToken: string,
  path: string,
  init: RequestInit = {},
  fetchImpl: FetchLike = fetch,
): Promise<T> {
  const res = await fetchImpl(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Gmail API ${res.status}: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export async function getGmailProfile(
  accessToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ emailAddress: string; messagesTotal?: number }> {
  return gmailFetch<{ emailAddress: string; messagesTotal?: number }>(accessToken, '/profile', {}, fetchImpl);
}

export async function listGmailMessageIds(
  accessToken: string,
  options: { maxResults?: number; after?: Date; query?: string } = {},
  fetchImpl: FetchLike = fetch,
): Promise<string[]> {
  const params = new URLSearchParams({ maxResults: String(Math.min(options.maxResults ?? 25, 100)) });
  const q = [options.query, options.after ? `after:${Math.floor(options.after.getTime() / 1000)}` : undefined]
    .filter(Boolean)
    .join(' ');
  if (q) params.set('q', q);
  const data = await gmailFetch<{ messages?: Array<{ id: string }> }>(
    accessToken,
    `/messages?${params.toString()}`,
    {},
    fetchImpl,
  );
  return (data.messages ?? []).map((m) => m.id);
}

export async function getGmailMessage(
  accessToken: string,
  messageId: string,
  fetchImpl: FetchLike = fetch,
): Promise<ParsedEmail> {
  const raw = await gmailFetch<GmailMessageResource>(
    accessToken,
    `/messages/${encodeURIComponent(messageId)}?format=full`,
    {},
    fetchImpl,
  );
  return parseGmailMessage(raw);
}

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for non-ASCII subjects/names.
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function buildRawEmail(params: {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}): string {
  const headers = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    `Subject: ${encodeHeader(params.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  if (params.inReplyTo) {
    headers.push(`In-Reply-To: ${params.inReplyTo}`);
    headers.push(`References: ${params.references ?? params.inReplyTo}`);
  }
  const body = Buffer.from(params.body, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

export async function sendGmailMessage(
  accessToken: string,
  params: { from: string; to: string; subject: string; body: string; threadId?: string; inReplyTo?: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ id: string; threadId?: string }> {
  const raw = buildRawEmail(params);
  return gmailFetch<{ id: string; threadId?: string }>(
    accessToken,
    '/messages/send',
    {
      method: 'POST',
      body: JSON.stringify({
        raw: Buffer.from(raw, 'utf8').toString('base64url'),
        ...(params.threadId ? { threadId: params.threadId } : {}),
      }),
    },
    fetchImpl,
  );
}

export async function refreshGmailAccessToken(
  refreshToken: string,
  config: OAuthConfig = getGmailConfig() as OAuthConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ accessToken: string; expiresAt: Date; refreshToken?: string }> {
  if (!config) throw new Error('Gmail OAuth is not configured');
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!res.ok) throw new Error(`Gmail token refresh failed (${res.status})`);
  const data = (await res.json()) as { access_token?: string; expires_in?: number; refresh_token?: string };
  if (!data.access_token) throw new Error('Gmail token refresh returned no access token');
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000),
    refreshToken: data.refresh_token,
  };
}

export { GMAIL_SCOPES, buildGmailAuthUrl, getGmailConfig };
