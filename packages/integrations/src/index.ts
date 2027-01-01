export * from './webhooks';
export * from './nexapos';
export * from './nexapos-client';

/** Provider-agnostic helpers shared by Yvonne integrations. */
export interface IntegrationConfigField {
  key: string;
  label: string;
  required: boolean;
  secret?: boolean;
  description?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Redact a secret for display: keep at most the first 6 characters. */
export function maskSecret(secret: string): string {
  if (secret.length <= 6) return '••••••';
  return `${secret.slice(0, 6)}…`;
}
