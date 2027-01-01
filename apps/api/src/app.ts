import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { PrismaClient } from '@yvonne/database';
import {
  createErrorHandler,
  notFoundHandler,
} from './middleware/error';
import { createAuthenticate, csrfGuard } from './middleware/auth';
import { createTenantResolver } from './middleware/tenant';
import { createPublicAuthRouter } from './routes/auth';
import { createOrganizationsRouter } from './routes/organizations';
import { createAccountingRouter } from './routes/accounting';
import { createSalesRouter } from './routes/sales';
import { createPurchasesRouter } from './routes/purchases';
import { createExpensesRouter } from './routes/expenses';
import { createTaxRouter } from './routes/tax';
import { createPayrollRouter } from './routes/payroll';
import { createBillingRouter } from './routes/billing';
import { createIntegrationsRouter } from './routes/integrations';
import { createAuditRouter } from './routes/audit';
import { createCommunicationsRouter } from './routes/communications';
import { createVoiceRouter } from './routes/voice';
import { createAssistantRouter } from './routes/assistant';
import { createWebhooksRouter } from './routes/webhooks';
import { createApprovalsRouter } from './routes/approvals';
import { createDocumentsRouter } from './routes/documents';
import { createBankingRouter } from './routes/banking';

export interface AppDeps {
  prisma: PrismaClient;
  config: any;
  fetchImpl?: typeof fetch;
  model?: any;
}

export function createApp(deps: AppDeps) {
  const app = express();

  // Security headers
  app.use(helmet());

  // CORS - allow configured origins only
  const corsOrigins = deps.config?.corsOrigins || ['http://localhost:3000'];
  app.use(cors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  }));

  // Rate limiting
  const generalLimiter = rateLimit({
    windowMs: deps.config?.rateLimits?.general?.windowMs ?? 15 * 60 * 1000,
    max: deps.config?.rateLimits?.general?.max ?? 100,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api', generalLimiter);

  // Stricter limit on auth routes
  const authLimiter = rateLimit({
    windowMs: deps.config?.rateLimits?.auth?.windowMs ?? 15 * 60 * 1000,
    max: deps.config?.rateLimits?.auth?.max ?? 10,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api/auth', authLimiter);

  // Raw body capture for webhooks (must be before json parser)
  app.use('/api/webhooks', express.raw({ type: '*/*', limit: '50mb' }));

  // Standard JSON body parser
  app.use(express.json({ limit: '50mb' }));

  // Cookie parsing for sessions + CSRF
  app.use(cookieParser());

  // Authenticate session / API token first, then resolve the active business tenant
  app.use(createAuthenticate(deps));
  app.use(createTenantResolver(deps));
  app.use(csrfGuard);

  // Signature-verified webhooks (public, raw body, no session required)
  app.use('/api/webhooks', createWebhooksRouter(deps));

  // Public routes (no auth required): register, login, invitation accept
  app.use('/api', createPublicAuthRouter(deps));

  // All other API routes require auth; mount them under /api/v1
  const v1Router = express.Router();
  v1Router.use('/organizations', createOrganizationsRouter(deps));
  v1Router.use('/businesses', createAccountingRouter(deps));
  v1Router.use('/sales', createSalesRouter(deps));
  v1Router.use('/purchases', createPurchasesRouter(deps));
  v1Router.use('/expenses', createExpensesRouter(deps));
  v1Router.use('/tax', createTaxRouter(deps));
  v1Router.use('/payroll', createPayrollRouter(deps));
  v1Router.use('/billing', createBillingRouter(deps));
  v1Router.use('/integrations', createIntegrationsRouter(deps));
  v1Router.use('/audit', createAuditRouter(deps));
  v1Router.use('/communications', createCommunicationsRouter(deps));
  v1Router.use('/voice', createVoiceRouter(deps));
  v1Router.use('/assistant', createAssistantRouter(deps));
  v1Router.use('/approvals', createApprovalsRouter(deps));
  v1Router.use('/documents', createDocumentsRouter(deps));
  v1Router.use('/banking', createBankingRouter(deps));

  app.use('/api/v1', v1Router);

  // Health check
  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  // Configuration status (no secrets, booleans only)
  app.get('/api/v1/system/status', (_req, res) => {
    const c = deps.config;
    res.json({
      data: {
        database: Boolean(c.databaseUrl),
        realtimeVoice: Boolean(c.voice?.openaiApiKey),
        ai: Boolean(c.ai?.apiKey || c.ai?.gatewayApiKey),
        gmailOAuth: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
        outlookOAuth: Boolean(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET),
        stripe: Boolean(process.env.STRIPE_SECRET_KEY),
        nexaPos: Boolean(process.env.NEXAPOS_API_BASE_URL),
        documentExtraction: Boolean(process.env.DOCUMENT_EXTRACTION_PROVIDER),
      },
    });
  });

  // Error handlers (must be after all routes)
  app.use(notFoundHandler);
  app.use(createErrorHandler());

  return app;
}


