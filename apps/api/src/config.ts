import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
/** Repository workspace root for apps/api — works from both src/ (tsx/vitest) and dist/ (bundled). */
export const API_ROOT = path.resolve(moduleDir, '..');

function loadEnvFiles(nodeEnv: string): void {
  const files = nodeEnv === 'test' ? ['.env.test', '.env'] : nodeEnv === 'production' ? [] : ['.env'];
  for (const file of files) {
    dotenv.config({ path: path.join(API_ROOT, file), override: false });
  }
}

const boolFromEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return defaultValue;
      return v === 'true' || v === '1';
    });

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_URL: z.string().url().default('http://localhost:3000'),
  API_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(10, 'DATABASE_URL is required'),
  SESSION_JWT_SECRET: z.string().min(32, 'SESSION_JWT_SECRET must be at least 32 characters'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  COOKIE_SECURE: boolFromEnv(false),
  COOKIE_DOMAIN: z.string().optional().default(''),
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => {
      try {
        return Buffer.from(v, 'base64').length === 32;
      } catch {
        return false;
      }
    }, 'ENCRYPTION_KEY must be a base64-encoded 32-byte key'),
  STORAGE_DRIVER: z.enum(['local']).default('local'),
  STORAGE_LOCAL_PATH: z.string().default('./storage'),
  AI_PROVIDER: z.string().default('openai-compatible'),
  AI_MODEL: z.string().default('gpt-4.1-mini'),
  AI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  AI_API_KEY: z.string().optional().default(''),
  AI_GATEWAY_API_KEY: z.string().optional().default(''),
  AI_GATEWAY_MODEL: z.string().optional().default('openai/gpt-4.1-mini'),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_REALTIME_SESSIONS_URL: z.string().url().default('https://api.openai.com/v1/realtime/sessions'),
  VOICE_REALTIME_MODEL: z.string().default('gpt-realtime'),
  VOICE_REALTIME_VOICE: z.string().default('marin'),
  VOICE_FALLBACK_ENABLED: boolFromEnv(true),
  NEXAPOS_API_BASE_URL: z.string().optional().default(''),
  NEXAPOS_API_KEY: z.string().optional().default(''),
  NEXAPOS_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  STRIPE_SECRET_KEY: z.string().optional().default(''),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(240),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(3).default(20),
  WEBHOOK_RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(300),
  LOG_LEVEL: z.string().default('info'),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  appUrl: string;
  apiUrl: string;
  corsOrigins: string[];
  databaseUrl: string;
  sessionJwtSecret: string;
  sessionTtlDays: number;
  cookieSecure: boolean;
  cookieDomain: string | undefined;
  encryptionKey: string;
  storageDriver: 'local';
  storageLocalPath: string;
  ai: {
    apiKey: string;
    baseUrl: string;
    model: string;
    gatewayApiKey: string;
    gatewayModel: string;
  };
  voice: {
    openaiApiKey: string;
    sessionsUrl: string;
    model: string;
    defaultVoice: string;
    fallbackEnabled: boolean;
  };
  nexaPos: {
    toleranceSeconds: number;
  };
  stripeSecretKey: string;
  rateLimits: {
    windowMs: number;
    max: number;
    authMax: number;
    webhookMax: number;
  };
  logLevel: string;
  env: Record<string, string | undefined>;
}

/** Load and validate config from an env record. Throws a readable error on invalid values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid API configuration — ${details}`);
  }
  const v = parsed.data;
  const storageLocalPath = path.isAbsolute(v.STORAGE_LOCAL_PATH)
    ? v.STORAGE_LOCAL_PATH
    : path.resolve(API_ROOT, v.STORAGE_LOCAL_PATH);
  return {
    nodeEnv: v.NODE_ENV,
    port: v.API_PORT,
    appUrl: v.APP_URL,
    apiUrl: v.API_URL,
    corsOrigins: v.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    databaseUrl: v.DATABASE_URL,
    sessionJwtSecret: v.SESSION_JWT_SECRET,
    sessionTtlDays: v.SESSION_TTL_DAYS,
    cookieSecure: v.COOKIE_SECURE,
    cookieDomain: v.COOKIE_DOMAIN || undefined,
    encryptionKey: v.ENCRYPTION_KEY,
    storageDriver: v.STORAGE_DRIVER,
    storageLocalPath,
    ai: {
      apiKey: v.AI_API_KEY.trim(),
      baseUrl: v.AI_BASE_URL,
      model: v.AI_MODEL,
      gatewayApiKey: v.AI_GATEWAY_API_KEY.trim(),
      gatewayModel: v.AI_GATEWAY_MODEL,
    },
    voice: {
      openaiApiKey: v.OPENAI_API_KEY.trim(),
      sessionsUrl: v.OPENAI_REALTIME_SESSIONS_URL,
      model: v.VOICE_REALTIME_MODEL,
      defaultVoice: v.VOICE_REALTIME_VOICE,
      fallbackEnabled: v.VOICE_FALLBACK_ENABLED,
    },
    nexaPos: { toleranceSeconds: v.NEXAPOS_WEBHOOK_TOLERANCE_SECONDS },
    stripeSecretKey: v.STRIPE_SECRET_KEY.trim(),
    rateLimits: {
      windowMs: v.RATE_LIMIT_WINDOW_MS,
      max: v.RATE_LIMIT_MAX,
      authMax: v.AUTH_RATE_LIMIT_MAX,
      webhookMax: v.WEBHOOK_RATE_LIMIT_MAX,
    },
    logLevel: v.LOG_LEVEL,
    env,
  };
}

let cached: AppConfig | undefined;

/** Process-wide config. Loads .env.test/.env on first use. */
export function getConfig(): AppConfig {
  if (!cached) {
    loadEnvFiles(process.env.NODE_ENV ?? 'development');
    cached = loadConfig(process.env);
  }
  return cached;
}
