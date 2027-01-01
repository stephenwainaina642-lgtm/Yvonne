import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildGmailAuthUrl,
  buildMicrosoftAuthUrl,
  classifyEmailContent,
  createOAuthState,
  decryptSecret,
  encryptSecret,
  getGmailConfig,
  getMicrosoftConfig,
  normalizeGmailTokens,
  verifyOAuthState,
} from '../src/index';

const key = randomBytes(32).toString('base64');

describe('@yvonne/email', () => {
  it('encrypts and decrypts secrets with AES-256-GCM and detects tampering', () => {
    const encrypted = encryptSecret('refresh-token-123', key);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(encrypted).not.toContain('refresh-token-123');
    expect(decryptSecret(encrypted, key)).toBe('refresh-token-123');
    const parts = encrypted.split('.');
    parts[3] = `${parts[3]!.slice(0, -2)}xx`;
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
    expect(() => encryptSecret('x', 'not-a-valid-key')).toThrow();
  });

  it('signs and verifies OAuth state with expiry and provider checks', () => {
    const secret = 'oauth-state-secret';
    const token = createOAuthState({ provider: 'gmail', organizationId: 'org1', userId: 'user1' }, secret, 600);
    const verified = verifyOAuthState(token, secret, Math.floor(Date.now() / 1000));
    expect(verified).toMatchObject({ provider: 'gmail', organizationId: 'org1', userId: 'user1' });
    expect(verifyOAuthState(token, 'wrong-secret')).toBeNull();
    const [data, sig] = token.split('.');
    expect(verifyOAuthState(`${data}x.${sig}`, secret)).toBeNull();
    expect(verifyOAuthState(token, secret, Math.floor(Date.now() / 1000) + 601)).toBeNull();
    expect(verifyOAuthState('garbage', secret)).toBeNull();
  });

  it('builds provider auth URLs and reads config from env only when complete', () => {
    expect(getGmailConfig({})).toBeNull();
    const gmail = getGmailConfig({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REDIRECT_URI: 'http://localhost/cb' });
    expect(gmail).not.toBeNull();
    const gUrl = new URL(buildGmailAuthUrl(gmail!, 'state-1'));
    expect(gUrl.searchParams.get('scope')).toContain('gmail.send');
    expect(gUrl.searchParams.get('access_type')).toBe('offline');
    expect(gUrl.searchParams.get('state')).toBe('state-1');

    const ms = getMicrosoftConfig({ MICROSOFT_CLIENT_ID: 'cid', MICROSOFT_CLIENT_SECRET: 'sec', MICROSOFT_REDIRECT_URI: 'http://localhost/cb' });
    const mUrl = new URL(buildMicrosoftAuthUrl(ms!, 'state-2'));
    expect(mUrl.hostname).toBe('login.microsoftonline.com');
    expect(mUrl.searchParams.get('scope')).toContain('Mail.Send');

    const tokens = normalizeGmailTokens({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    expect(tokens.accessToken).toBe('a');
    expect(tokens.expiresAt).toBeDefined();
  });

  it('classifies emails deterministically with explainable signals', () => {
    const invoice = classifyEmailContent({
      subject: 'Invoice INV-2041 from Acme Supplies',
      bodyText: 'Please find the attached tax invoice. Amount due: KES 45,000 payable before 30 April.',
      hasAttachments: true,
    });
    expect(invoice.classification).toBe('INVOICE');
    expect(invoice.requiresAction).toBe(true);
    expect(invoice.signals).toContain('invoice keyword');
    expect(invoice.confidence).toBeGreaterThan(0.5);

    const statement = classifyEmailContent({ subject: 'Your monthly statement of account', bodyText: 'Closing balance as at 31 March.' });
    expect(statement.classification).toBe('STATEMENT');
    expect(statement.requiresAction).toBe(false);

    const remittance = classifyEmailContent({ subject: 'Remittance advice for March', bodyText: 'Please see the payment advice attached.' });
    expect(remittance.classification).toBe('REMITTANCE');

    const query = classifyEmailContent({ subject: 'Question about our account', bodyText: 'Could you please clarify the outstanding balance on our account?' });
    expect(query.classification).toBe('QUERY');

    const other = classifyEmailContent({ subject: 'Lunch tomorrow?', bodyText: 'Are you free at noon?' });
    expect(other.classification).toBe('OTHER');
  });
});
