import type { ActorType, Business, PrismaClient } from '@yvonne/database';
import type { LanguageModel } from 'ai';
import type { AppConfig } from './config';

export interface AppDeps {
  prisma: PrismaClient;
  config: AppConfig;
  /** Injectable fetch for outbound provider calls (tests). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Optional language model override for the assistant (tests or custom providers). */
  model?: LanguageModel;
}

export type AuthContext =
  | {
      kind: 'session';
      userId: string;
      sessionId: string;
      name: string;
      email: string;
    }
  | {
      kind: 'api_token';
      tokenId: string;
      tokenName: string;
      organizationId: string;
      businessId: string;
      scopes: string[];
      createdById: string;
    };

export interface TenantContext {
  organizationId: string;
  businessId: string;
  business: Business;
  businessName: string;
  baseCurrency: string;
  countryCode: string;
  timezone: string;
  memberId: string | null;
  userId: string | null;
  actorId: string;
  actorType: ActorType;
  roleKey: string | null;
  grants: string[];
  today: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      auth?: AuthContext;
      tenant?: TenantContext;
    }
  }
}

export {};
