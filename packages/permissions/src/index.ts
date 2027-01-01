/**
 * @yvonne/permissions — granular RBAC and the three-class autonomy model.
 *
 * These definitions are shared by the API (authorization middleware) and the
 * agent runtime (tool gating). Frontend checks are never authoritative.
 */

export const PERMISSIONS = [
  'organization:read',
  'organization:update',
  'organization:delete',
  'members:read',
  'members:invite',
  'members:manage',
  'billing:read',
  'billing:manage',
  'business:read',
  'business:create',
  'business:update',
  'business:delete',
  'accounts:read',
  'accounts:manage',
  'periods:read',
  'periods:manage',
  'periods:close',
  'journals:read',
  'journals:create',
  'journals:post',
  'journals:reverse',
  'invoices:read',
  'invoices:create',
  'invoices:update',
  'invoices:void',
  'payments:read',
  'payments:create',
  'payments:approve',
  'customers:read',
  'customers:manage',
  'suppliers:read',
  'suppliers:manage',
  'bills:read',
  'bills:create',
  'bills:update',
  'bills:void',
  'expenses:read',
  'expenses:create',
  'expenses:approve',
  'banking:read',
  'banking:manage',
  'banking:reconcile',
  'reports:read',
  'reports:export',
  'payroll:read',
  'payroll:manage',
  'payroll:approve',
  'tax:read',
  'tax:manage',
  'documents:read',
  'documents:upload',
  'documents:verify',
  'documents:delete',
  'assistant:use',
  'approvals:read',
  'approvals:decide',
  'approvals:manage_policies',
  'integrations:read',
  'integrations:manage',
  'communications:read',
  'communications:manage',
  'communications:send',
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const READ_ONLY: Permission[] = [
  'organization:read',
  'members:read',
  'billing:read',
  'business:read',
  'accounts:read',
  'periods:read',
  'journals:read',
  'invoices:read',
  'payments:read',
  'customers:read',
  'suppliers:read',
  'bills:read',
  'expenses:read',
  'banking:read',
  'reports:read',
  'payroll:read',
  'tax:read',
  'documents:read',
  'assistant:use',
  'approvals:read',
  'integrations:read',
  'communications:read',
];

const AP_OFFICER: Permission[] = [
  'business:read',
  'suppliers:read',
  'suppliers:manage',
  'bills:read',
  'bills:create',
  'bills:update',
  'expenses:read',
  'expenses:create',
  'payments:read',
  'payments:create',
  'accounts:read',
  'documents:read',
  'documents:upload',
  'banking:read',
  'reports:read',
  'assistant:use',
  'approvals:read',
  'tax:read',
];

const AR_OFFICER: Permission[] = [
  'business:read',
  'customers:read',
  'customers:manage',
  'invoices:read',
  'invoices:create',
  'invoices:update',
  'payments:read',
  'payments:create',
  'accounts:read',
  'documents:read',
  'documents:upload',
  'banking:read',
  'reports:read',
  'assistant:use',
  'approvals:read',
  'tax:read',
];

const ACCOUNTANT: Permission[] = [
  'business:read',
  'accounts:read',
  'accounts:manage',
  'periods:read',
  'journals:read',
  'journals:create',
  'journals:post',
  'journals:reverse',
  'invoices:read',
  'invoices:create',
  'invoices:update',
  'invoices:void',
  'payments:read',
  'payments:create',
  'customers:read',
  'customers:manage',
  'suppliers:read',
  'suppliers:manage',
  'bills:read',
  'bills:create',
  'bills:update',
  'bills:void',
  'expenses:read',
  'expenses:create',
  'banking:read',
  'banking:manage',
  'banking:reconcile',
  'reports:read',
  'reports:export',
  'payroll:read',
  'payroll:manage',
  'tax:read',
  'tax:manage',
  'documents:read',
  'documents:upload',
  'documents:verify',
  'assistant:use',
  'approvals:read',
  'integrations:read',
  'communications:read',
  'communications:manage',
];

const FINANCE_MANAGER: Permission[] = [
  ...ACCOUNTANT,
  'periods:manage',
  'periods:close',
  'payments:approve',
  'expenses:approve',
  'payroll:approve',
  'approvals:decide',
  'approvals:manage_policies',
  'communications:send',
  'audit:read',
  'billing:read',
];

const ADMINISTRATOR: Permission[] = [
  ...new Set<Permission>([
    ...FINANCE_MANAGER,
    'organization:read',
    'organization:update',
    'members:read',
    'members:invite',
    'members:manage',
    'business:create',
    'business:update',
    'integrations:manage',
    'communications:send',
    'documents:delete',
  ]),
];

const BUSINESS_OWNER: Permission[] = [
  ...new Set<Permission>([
    ...ADMINISTRATOR,
    'members:read',
    'members:invite',
    'members:manage',
    'business:delete',
  ]),
];

const CASHIER: Permission[] = [
  'business:read',
  'customers:read',
  'invoices:read',
  'payments:read',
  'payments:create',
  'documents:read',
  'documents:upload',
  'assistant:use',
];

export interface RoleDefinition {
  key: string;
  name: string;
  description: string;
  permissions: Permission[] | ['*'];
}

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    key: 'owner',
    name: 'Organization Owner',
    description: 'Full control of the organization, its businesses, billing and security.',
    permissions: ['*'],
  },
  {
    key: 'business_owner',
    name: 'Business Owner',
    description: 'Full operational control of the businesses they own.',
    permissions: BUSINESS_OWNER,
  },
  {
    key: 'administrator',
    name: 'Administrator',
    description: 'Manages users, operations, integrations and finance workflows.',
    permissions: ADMINISTRATOR,
  },
  {
    key: 'finance_manager',
    name: 'Finance Manager',
    description: 'Oversees accounting, approvals, period close and financial controls.',
    permissions: FINANCE_MANAGER,
  },
  {
    key: 'accountant',
    name: 'Accountant',
    description: 'Maintains day-to-day books, documents, banking and reports.',
    permissions: ACCOUNTANT,
  },
  {
    key: 'ap_officer',
    name: 'Accounts Payable Officer',
    description: 'Processes supplier bills, expenses and payment requests.',
    permissions: AP_OFFICER,
  },
  {
    key: 'ar_officer',
    name: 'Accounts Receivable Officer',
    description: 'Manages customers, invoices and collections.',
    permissions: AR_OFFICER,
  },
  {
    key: 'cashier',
    name: 'Cashier',
    description: 'Records customer payments against issued invoices.',
    permissions: CASHIER,
  },
  {
    key: 'auditor',
    name: 'Auditor',
    description: 'Read-only access across records plus audit trail and exports.',
    permissions: [...READ_ONLY, 'reports:export', 'audit:read'],
  },
  {
    key: 'employee',
    name: 'Employee',
    description: 'Limited access to the assistant and business profile.',
    permissions: ['business:read', 'assistant:use'],
  },
  {
    key: 'viewer',
    name: 'Read-only User',
    description: 'Can view financial records and run reports but cannot change data.',
    permissions: READ_ONLY,
  },
];

export type RoleKey =
  | 'owner'
  | 'business_owner'
  | 'administrator'
  | 'finance_manager'
  | 'accountant'
  | 'ap_officer'
  | 'ar_officer'
  | 'cashier'
  | 'auditor'
  | 'employee'
  | 'viewer';

export function getRoleDefinition(key: string): RoleDefinition | undefined {
  return ROLE_DEFINITIONS.find((r) => r.key === key);
}

/** Resolve effective permissions for a role definition or stored permissions array. */
export function resolveRolePermissions(role: { key?: string; permissions: readonly string[] }): string[] {
  if (role.permissions.includes('*')) return ['*'];
  if (role.permissions.length === 0 && role.key) {
    const def = getRoleDefinition(role.key);
    if (def) return [...def.permissions];
  }
  return [...role.permissions];
}

export function matchesPermission(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true;
  if (granted.endsWith(':*')) {
    const namespace = granted.slice(0, -1); // keep colon
    return required.startsWith(namespace);
  }
  return false;
}

export function hasPermission(granted: readonly string[], required: string): boolean {
  return granted.some((g) => matchesPermission(g, required));
}

export function hasAnyPermission(granted: readonly string[], required: readonly string[]): boolean {
  return required.some((p) => hasPermission(granted, p));
}

export function hasAllPermissions(granted: readonly string[], required: readonly string[]): boolean {
  return required.every((p) => hasPermission(granted, p));
}

// ───────────────────────────── Execution classes ─────────────────────────────

export type ExecutionClass = 'A' | 'B' | 'C';

export const EXECUTION_CLASS_LABELS: Record<ExecutionClass, string> = {
  A: 'Automatic',
  B: 'Policy-controlled',
  C: 'Human approval required',
};

export interface ActionDefinition {
  actionType: string;
  executionClass: ExecutionClass;
  permission: Permission;
  title: string;
  description: string;
}

export const ACTION_DEFINITIONS: Record<string, ActionDefinition> = {
  'report.analyze': {
    actionType: 'report.analyze',
    executionClass: 'A',
    permission: 'reports:read',
    title: 'Analyze financial reports',
    description: 'Read authorized accounting records and explain results.',
  },
  'document.review': {
    actionType: 'document.review',
    executionClass: 'A',
    permission: 'documents:read',
    title: 'Review documents',
    description: 'Summarize uploaded documents and flag missing evidence.',
  },
  'journal.create_draft': {
    actionType: 'journal.create_draft',
    executionClass: 'A',
    permission: 'journals:create',
    title: 'Prepare draft journal',
    description: 'Prepare a balanced draft journal entry for human review.',
  },
  'email.draft': {
    actionType: 'email.draft',
    executionClass: 'A',
    permission: 'assistant:use',
    title: 'Draft an email',
    description: 'Prepare an email draft without sending it.',
  },
  'reminder.send': {
    actionType: 'reminder.send',
    executionClass: 'B',
    permission: 'communications:send',
    title: 'Send payment reminder',
    description: 'Send a routine payment reminder when an approval policy allows it.',
  },
  'email.send': {
    actionType: 'email.send',
    executionClass: 'B',
    permission: 'communications:send',
    title: 'Send email',
    description: 'Send an approved email to a customer or supplier.',
  },
  'journal.post': {
    actionType: 'journal.post',
    executionClass: 'B',
    permission: 'journals:post',
    title: 'Post journal entry',
    description: 'Post a prepared journal to the general ledger.',
  },
  'invoice.generate_recurring': {
    actionType: 'invoice.generate_recurring',
    executionClass: 'B',
    permission: 'invoices:create',
    title: 'Generate recurring invoice',
    description: 'Issue a recurring invoice from an approved template.',
  },
  'reconciliation.auto_match': {
    actionType: 'reconciliation.auto_match',
    executionClass: 'B',
    permission: 'banking:reconcile',
    title: 'Auto-match bank transactions',
    description: 'Match high-confidence bank transactions.',
  },
  'period.close': {
    actionType: 'period.close',
    executionClass: 'C',
    permission: 'periods:close',
    title: 'Close accounting period',
    description: 'Close an accounting period and prevent further posting.',
  },
  'payment.execute': {
    actionType: 'payment.execute',
    executionClass: 'C',
    permission: 'payments:approve',
    title: 'Execute payment',
    description: 'Initiate an outbound payment through a payment provider.',
  },
  'tax.submit_return': {
    actionType: 'tax.submit_return',
    executionClass: 'C',
    permission: 'tax:manage',
    title: 'Submit tax return',
    description: 'File a tax return with a revenue authority.',
  },
  'payroll.change': {
    actionType: 'payroll.change',
    executionClass: 'C',
    permission: 'payroll:manage',
    title: 'Change payroll',
    description: 'Change employee pay, deductions or payroll runs.',
  },
  'payroll.approve': {
    actionType: 'payroll.approve',
    executionClass: 'C',
    permission: 'payroll:approve',
    title: 'Approve payroll',
    description: 'Approve a payroll run for payment and posting.',
  },
  'adjustment.material': {
    actionType: 'adjustment.material',
    executionClass: 'C',
    permission: 'journals:reverse',
    title: 'Material adjustment',
    description: 'Post a material adjusting or reversing journal.',
  },
  'supplier.change_bank_details': {
    actionType: 'supplier.change_bank_details',
    executionClass: 'C',
    permission: 'suppliers:manage',
    title: 'Change supplier bank details',
    description: 'Change the bank account details used to pay a supplier.',
  },
  'refund.execute_high_value': {
    actionType: 'refund.execute_high_value',
    executionClass: 'C',
    permission: 'payments:approve',
    title: 'Execute high-value refund',
    description: 'Send a high-value refund to a customer.',
  },
  'document.delete_sensitive': {
    actionType: 'document.delete_sensitive',
    executionClass: 'C',
    permission: 'documents:delete',
    title: 'Delete sensitive records',
    description: 'Delete legally sensitive documents or financial records.',
  },
};

export function getActionDefinition(actionType: string): ActionDefinition | undefined {
  return ACTION_DEFINITIONS[actionType];
}

export interface PolicyLike {
  actionType: string;
  executionClass: ExecutionClass;
  autoApprove: boolean;
  thresholdAmount?: string | number | null;
  isActive?: boolean;
}

export type PolicyDecision = 'AUTO' | 'REQUIRES_APPROVAL';

export interface EvaluatePolicyContext {
  amount?: string | number | null;
  policies?: readonly PolicyLike[];
}

/**
 * Decide whether an action may execute automatically or requires human approval.
 * - Class C actions ALWAYS require human approval.
 * - Class B actions auto-execute only when an active policy explicitly allows it
 *   and the amount is within the configured threshold.
 * - Unknown actions default to REQUIRES_APPROVAL (fail closed).
 */
export function evaluateActionPolicy(actionType: string, ctx: EvaluatePolicyContext = {}): PolicyDecision {
  const definition = getActionDefinition(actionType);
  if (!definition) return 'REQUIRES_APPROVAL';

  const policy = ctx.policies?.find((p) => p.actionType === actionType && p.isActive !== false);
  const executionClass = policy?.executionClass ?? definition.executionClass;

  if (executionClass === 'A') return 'AUTO';
  if (executionClass === 'C') return 'REQUIRES_APPROVAL';
  if (!policy || !policy.autoApprove) return 'REQUIRES_APPROVAL';

  if (policy.thresholdAmount !== undefined && policy.thresholdAmount !== null) {
    const threshold = Number(policy.thresholdAmount);
    const amount = ctx.amount === undefined || ctx.amount === null ? NaN : Number(ctx.amount);
    if (!Number.isFinite(threshold) || !Number.isFinite(amount) || amount > threshold) {
      return 'REQUIRES_APPROVAL';
    }
  }
  return 'AUTO';
}

/**
 * API-token scopes: tokens carry a subset of permissions or a namespace wildcard.
 */
export function scopesAllow(scopes: readonly string[], required: string): boolean {
  return hasPermission(scopes, required);
}
