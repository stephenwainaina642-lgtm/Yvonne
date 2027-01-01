import { describe, expect, it } from 'vitest';
import { computeAuditChainHash, computeAuditHash, describeAuditAction, diffRecords, redactSensitive } from '../src/index';

describe('@yvonne/audit', () => {
  it('redacts credentials and session material recursively', () => {
    const redacted = redactSensitive({
      name: 'Acme',
      password: 'p',
      nested: { apiKey: 'k', authorization: 'Bearer x', keep: 1 },
      list: [{ token: 't', note: 'ok' }],
    });
    expect(redacted).toEqual({
      name: 'Acme',
      password: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', authorization: '[REDACTED]', keep: 1 },
      list: [{ token: '[REDACTED]', note: 'ok' }],
    });
  });

  it('computes deterministic hashes independent of key order', () => {
    const a = { action: 'invoice.created', entityType: 'Invoice', entityId: 'i1', after: { b: 1, a: 2 }, createdAt: new Date('2026-01-01T00:00:00Z') };
    const b = { ...a, after: { a: 2, b: 1 } };
    expect(computeAuditHash(a)).toBe(computeAuditHash(b));
    expect(computeAuditHash({ ...a, action: 'invoice.voided' })).not.toBe(computeAuditHash(a));
    const h1 = computeAuditChainHash(a, null);
    const h2 = computeAuditChainHash(b, h1);
    expect(h1).not.toBe(h2);
    expect(computeAuditChainHash(a, null)).toBe(h1);
  });

  it('diffs only changed fields', () => {
    const { before, after } = diffRecords({ name: 'Old', status: 'DRAFT', same: 1 }, { name: 'New', status: 'DRAFT', same: 1 });
    expect(before).toEqual({ name: 'Old' });
    expect(after).toEqual({ name: 'New' });
    expect(describeAuditAction('approval.requested')).toBe('approval requested');
  });
});
