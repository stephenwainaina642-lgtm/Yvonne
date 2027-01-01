import { MICROSOFT_SCOPES, buildMicrosoftAuthUrl, getMicrosoftConfig, type OAuthConfig } from '@yvonne/email';
import type { ParsedEmail } from '@yvonne/integration-gmail';

export type FetchLike = typeof fetch;

const GRAPH = 'https://graph.microsoft.com/v1.0/me';

export interface OutlookMessageResource {
  id: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  from?: { emailAddress?: { address?: string; name?: string } };
  toRecipients?: Array<{ emailAddress?: { address?: string; name?: string } }>;
  ccRecipients?: Array<{ emailAddress?: { address?: string; name?: string } }>;
  receivedDateTime?: string;
  hasAttachments?: boolean;
  isRead?: boolean;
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

export function parseOutlookMessage(resource: OutlookMessageResource): ParsedEmail {
  const bodyContent = resource.body?.content ?? '';
  const bodyText =
    resource.body?.contentType?.toLowerCase() === 'html' ? stripHtml(bodyContent) : bodyContent.trim();
  const address = resource.from?.emailAddress;
  return {
    providerMessageId: resource.id,
    threadId: resource.conversationId ?? null,
    subject: resource.subject?.trim() || '(no subject)',
    from: {
      address: (address?.address ?? '').toLowerCase(),
      name: address?.name || undefined,
    },
    to: (resource.toRecipients ?? [])
      .map((r) => r.emailAddress?.address?.toLowerCase())
      .filter((a): a is string => Boolean(a)),
    cc: (resource.ccRecipients ?? [])
      .map((r) => r.emailAddress?.address?.toLowerCase())
      .filter((a): a is string => Boolean(a)),
    snippet: resource.bodyPreview ?? bodyText.slice(0, 200),
    bodyText,
    receivedAt: resource.receivedDateTime ? new Date(resource.receivedDateTime) : new Date(),
    attachments: [],
    labelIds: resource.isRead ? ['READ'] : ['UNREAD'],
  };
}

async function graphFetch<T>(
  accessToken: string,
  path: string,
  init: RequestInit = {},
  fetchImpl: FetchLike = fetch,
): Promise<T> {
  const res = await fetchImpl(`${GRAPH}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Microsoft Graph ${res.status}: ${text.slice(0, 300)}`);
  }
  if (res.status === 202) return undefined as T;
  return (await res.json()) as T;
}

export async function getOutlookProfile(
  accessToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ emailAddress: string; displayName?: string }> {
  const me = await graphFetch<{ mail?: string; userPrincipalName?: string; displayName?: string }>(accessToken, '', {}, fetchImpl);
  return { emailAddress: me.mail ?? me.userPrincipalName ?? '', displayName: me.displayName };
}

export async function listOutlookMessages(
  accessToken: string,
  options: { top?: number; after?: Date } = {},
  fetchImpl: FetchLike = fetch,
): Promise<ParsedEmail[]> {
  const params = new URLSearchParams({
    $top: String(Math.min(options.top ?? 25, 50)),
    $orderby: 'receivedDateTime desc',
    $select:
      'id,conversationId,subject,bodyPreview,body,from,toRecipients,ccRecipients,receivedDateTime,hasAttachments,isRead',
  });
  if (options.after) params.set('$filter', `receivedDateTime gt ${options.after.toISOString()}`);
  const data = await graphFetch<{ value?: OutlookMessageResource[] }>(
    accessToken,
    `/mailFolders/inbox/messages?${params.toString()}`,
    {},
    fetchImpl,
  );
  return (data.value ?? []).map(parseOutlookMessage);
}

export async function sendOutlookMessage(
  accessToken: string,
  params: { to: string; subject: string; body: string; replyToMessageId?: string },
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  if (params.replyToMessageId) {
    await graphFetch(
      accessToken,
      `/messages/${encodeURIComponent(params.replyToMessageId)}/reply`,
      { method: 'POST', body: JSON.stringify({ comment: params.body }) },
      fetchImpl,
    );
    return;
  }
  await graphFetch(
    accessToken,
    '/sendMail',
    {
      method: 'POST',
      body: JSON.stringify({
        message: {
          subject: params.subject,
          body: { contentType: 'Text', content: params.body },
          toRecipients: [{ emailAddress: { address: params.to } }],
        },
        saveToSentItems: true,
      }),
    },
    fetchImpl,
  );
}

export async function refreshMicrosoftAccessToken(
  refreshToken: string,
  config: OAuthConfig = getMicrosoftConfig() as OAuthConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ accessToken: string; expiresAt: Date; refreshToken?: string }> {
  if (!config) throw new Error('Microsoft OAuth is not configured');
  const tenant = encodeURIComponent(config.tenantId ?? 'common');
  const res = await fetchImpl(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!res.ok) throw new Error(`Microsoft token refresh failed (${res.status})`);
  const data = (await res.json()) as { access_token?: string; expires_in?: number; refresh_token?: string };
  if (!data.access_token) throw new Error('Microsoft token refresh returned no access token');
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000),
    refreshToken: data.refresh_token,
  };
}

export { MICROSOFT_SCOPES, buildMicrosoftAuthUrl, getMicrosoftConfig };
