import { describe, expect, it } from 'vitest';
import { buildGmailAuthUrl, getGmailConfig } from '@yvonne/email';
import {
  buildRawEmail,
  getGmailMessage,
  getGmailProfile,
  listGmailMessageIds,
  parseGmailMessage,
  sendGmailMessage,
} from '../src/index';
import { parseOutlookMessage, sendOutlookMessage } from '../../microsoft/src/index';

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

const gmailResource = {
  id: 'msg-1',
  threadId: 'thread-1',
  labelIds: ['INBOX'],
  snippet: 'Please find attached invoice',
  internalDate: String(Date.parse('2026-05-01T08:00:00Z')),
  payload: {
    mimeType: 'multipart/mixed',
    headers: [
      { name: 'From', value: 'Jane Wanjiku <jane@acme.co.ke>' },
      { name: 'To', value: 'Finance <finance@mybiz.co.ke>, ops@mybiz.co.ke' },
      { name: 'Cc', value: 'audit@mybiz.co.ke' },
      { name: 'Subject', value: 'Invoice INV-2041' },
    ],
    parts: [
      { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64url('Hello,\n\nAmount due is KES 45,000.') } }] },
      { mimeType: 'application/pdf', filename: 'invoice-2041.pdf', body: { attachmentId: 'att-1', size: 24000 } },
    ],
  },
};

describe('gmail adapter', () => {
  it('parses MIME messages into normalized email fields', () => {
    const parsed = parseGmailMessage(gmailResource);
    expect(parsed.providerMessageId).toBe('msg-1');
    expect(parsed.subject).toBe('Invoice INV-2041');
    expect(parsed.from).toEqual({ address: 'jane@acme.co.ke', name: 'Jane Wanjiku' });
    expect(parsed.to).toEqual(['finance@mybiz.co.ke', 'ops@mybiz.co.ke']);
    expect(parsed.cc).toEqual(['audit@mybiz.co.ke']);
    expect(parsed.bodyText).toContain('Amount due is KES 45,000.');
    expect(parsed.receivedAt.toISOString()).toBe('2026-05-01T08:00:00.000Z');
    expect(parsed.attachments).toEqual([{ fileName: 'invoice-2041.pdf', mimeType: 'application/pdf', sizeBytes: 24000, attachmentId: 'att-1' }]);
  });

  it('falls back to HTML body text when no plain part exists', () => {
    const parsed = parseGmailMessage({
      id: 'm2',
      payload: {
        mimeType: 'text/html',
        headers: [{ name: 'Subject', value: 'HTML only' }, { name: 'From', value: 'a@b.com' }],
        body: { data: b64url('<html><body><p>Hello <b>world</b>&amp; team</p><script>bad()</script></body></html>') },
      },
    });
    expect(parsed.bodyText).toBe('Hello world & team');
  });

  it('calls the Gmail REST API with bearer tokens', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      if (String(input).includes('/profile')) return new Response(JSON.stringify({ emailAddress: 'biz@example.com' }), { status: 200 });
      if (String(input).includes('/messages?')) return new Response(JSON.stringify({ messages: [{ id: 'm1' }, { id: 'm2' }] }), { status: 200 });
      if (String(input).includes('/messages/send')) return new Response(JSON.stringify({ id: 'sent-1', threadId: 't1' }), { status: 200 });
      return new Response(JSON.stringify(gmailResource), { status: 200 });
    }) as typeof fetch;

    await expect(getGmailProfile('tok', fakeFetch)).resolves.toMatchObject({ emailAddress: 'biz@example.com' });
    const ids = await listGmailMessageIds('tok', { maxResults: 10, query: 'has:attachment' }, fakeFetch);
    expect(ids).toEqual(['m1', 'm2']);
    const message = await getGmailMessage('tok', 'msg-1', fakeFetch);
    expect(message.subject).toBe('Invoice INV-2041');
    const sent = await sendGmailMessage('tok', { from: 'biz@example.com', to: 'jane@acme.co.ke', subject: 'Re: Invoice', body: 'Thank you' }, fakeFetch);
    expect(sent.id).toBe('sent-1');
    expect(requests.every((r) => (r.init?.headers as Record<string, string>)?.Authorization === 'Bearer tok')).toBe(true);
    const sendBody = JSON.parse(String(requests[requests.length - 1]!.init?.body)) as { raw: string };
    const decoded = Buffer.from(sendBody.raw, 'base64url').toString('utf8');
    expect(decoded).toContain('To: jane@acme.co.ke');
    expect(decoded).toContain('Subject: Re: Invoice');
  });

  it('builds RFC 2822 messages and auth URLs', () => {
    const raw = buildRawEmail({ from: 'a@b.com', to: 'c@d.com', subject: 'Salut — facture', body: 'Bonjour' });
    expect(raw).toContain('Subject: =?UTF-8?B?');
    expect(raw).toContain('Content-Type: text/plain; charset="UTF-8"');
    const config = getGmailConfig({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: 'http://localhost/cb' })!;
    expect(buildGmailAuthUrl(config, 'st')).toContain('accounts.google.com');
  });
});

describe('microsoft adapter', () => {
  it('parses Graph messages and sends mail', async () => {
    const parsed = parseOutlookMessage({
      id: 'AAMk1',
      conversationId: 'conv-1',
      subject: 'Statement of account',
      bodyPreview: 'Please find your statement',
      body: { contentType: 'html', content: '<p>Closing balance: <b>KES 12,000</b></p>' },
      from: { emailAddress: { address: 'Billing@Supplier.co.ke', name: 'Supplier Billing' } },
      toRecipients: [{ emailAddress: { address: 'finance@mybiz.co.ke' } }],
      receivedDateTime: '2026-05-02T09:15:00Z',
      hasAttachments: false,
      isRead: false,
    });
    expect(parsed).toMatchObject({
      providerMessageId: 'AAMk1',
      subject: 'Statement of account',
      bodyText: 'Closing balance: KES 12,000',
      from: { address: 'billing@supplier.co.ke', name: 'Supplier Billing' },
      to: ['finance@mybiz.co.ke'],
    });
    let captured: { url: string; body: string } | null = null;
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = { url: String(input), body: String(init?.body ?? '') };
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    await sendOutlookMessage('token', { to: 'jane@acme.co.ke', subject: 'Hello', body: 'Thanks' }, fakeFetch);
    expect(captured!.url).toContain('/me/sendMail');
    expect(JSON.parse(captured!.body).message.toRecipients[0].emailAddress.address).toBe('jane@acme.co.ke');
  });
});
