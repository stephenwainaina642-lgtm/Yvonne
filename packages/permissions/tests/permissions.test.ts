import { describe, expect, it } from 'vitest';
import {
  ACTION_DEFINITIONS,
  ROLE_DEFINITIONS,
  evaluateActionPolicy,
  getRoleDefinition,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  matchesPermission,
  resolveRolePermissions,
  scopesAllow,
  type PolicyLike,
} from '../src/index';

describe('@yvonne/permissions', () => {
  it('defines the expected system roles with owner as wildcard', () => {
    expect(ROLE_DEFINITIONS.length).toBeGreaterThanOrEqual(9);
    const owner = getRoleDefinition('owner');
    expect(owner?.permissions).toEqual(['*']);
    expect(getRoleDefinition('viewer')?.permissions).toContain('reports:read');
    expect(getRoleDefinition('viewer')?.permissions).not.toContain('journals:post');
  });

  it('resolves stored permissions or falls back to role definitions', () => {
    expect(resolveRolePermissions({ key: 'custom', permissions: ['invoices:read'] })).toEqual(['invoices:read']);
    expect(resolveRolePermissions({ key: 'auditor', permissions: [] })).toContain('audit:read');
    expect(resolveRolePermissions({ permissions: ['*'] })).toEqual(['*']);
  });

  it('matches exact permissions and namespace wildcards', () => {
    expect(matchesPermission('*', 'journals:post')).toBe(true);
    expect(matchesPermission('journals:*', 'journals:reverse')).toBe(true);
    expect(matchesPermission('journals:read', 'journals:post')).toBe(false);
    expect(hasPermission(['invoices:read', 'reports:read'], 'journal:read')).toBe(false);
    expect(hasAnyPermission(['invoices:read'], ['invoices:create', 'invoices:read'])).toBe(true);
    expect(hasAllPermissions(['invoices:read', 'reports:read'], ['invoices:read', 'audit:read'])).toBe(false);
    expect(scopesAllow(['journals:read'], 'journals:read')).toBe(true);
  });

  it('exposes A/B/C definitions for restricted actions', () => {
    const classC = Object.values(ACTION_DEFINITIONS).filter((a) => a.executionClass === 'C').map((a) => a.actionType);
    expect(classC).toEqual(
      expect.arrayContaining([
        'payment.execute',
        'period.close',
        'payroll.approve',
        'tax.submit_return',
        'supplier.change_bank_details',
        'refund.execute_high_value',
        'document.delete_sensitive',
      ]),
    );
    expect(ACTION_DEFINITIONS['report.analyze']?.executionClass).toBe('A');
  });

  it('allows class A automatically', () => {
    expect(evaluateActionPolicy('report.analyze')).toBe('AUTO');
    expect(evaluateActionPolicy('journal.create_draft')).toBe('AUTO');
  });

  it('requires human approval for class C actions even when a policy says autoApprove', () => {
    const policies: PolicyLike[] = [
      { actionType: 'period.close', executionClass: 'C', autoApprove: true, isActive: true },
      { actionType: 'payment.execute', executionClass: 'C', autoApprove: true },
    ];
    expect(evaluateActionPolicy('period.close', { policies })).toBe('REQUIRES_APPROVAL');
    expect(evaluateActionPolicy('payment.execute', { policies, amount: '1' })).toBe('REQUIRES_APPROVAL');
  });

  it('evaluates class B policies with thresholds', () => {
    const base: PolicyLike = { actionType: 'journal.post', executionClass: 'B', autoApprove: false, isActive: true };
    expect(evaluateActionPolicy('journal.post')).toBe('REQUIRES_APPROVAL');
    expect(evaluateActionPolicy('journal.post', { policies: [base], amount: '100' })).toBe('REQUIRES_APPROVAL');

    const enabled: PolicyLike = { ...base, autoApprove: true, thresholdAmount: '50000' };
    expect(evaluateActionPolicy('journal.post', { policies: [enabled], amount: '10000' })).toBe('AUTO');
    expect(evaluateActionPolicy('journal.post', { policies: [enabled], amount: '50000' })).toBe('AUTO');
    expect(evaluateActionPolicy('journal.post', { policies: [enabled], amount: '50000.01' })).toBe('REQUIRES_APPROVAL');
    expect(evaluateActionPolicy('journal.post', { policies: [enabled] })).toBe('REQUIRES_APPROVAL');
    expect(evaluateActionPolicy('journal.post', { policies: [{ ...enabled, isActive: false }], amount: '1' })).toBe(
      'REQUIRES_APPROVAL',
    );
  });

  it('fails closed for unknown actions', () => {
    expect(evaluateActionPolicy('unknown.action', { policies: [] })).toBe('REQUIRES_APPROVAL');
  });
});
