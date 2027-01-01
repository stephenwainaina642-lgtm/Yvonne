import { createApp } from './app';
import { PrismaClient } from '@yvonne/database';
import { createPrismaClient } from '@yvonne/database';
import { createServer } from 'http';
import dotenv from 'dotenv';

dotenv.config();

const prisma = createPrismaClient(process.env.DATABASE_URL ?? 'postgresql://yvonne:yvonne_local_dev@127.0.0.1:5432/yvonne_dev');

const config = {
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 30),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  cookieDomain: process.env.COOKIE_DOMAIN ?? null,
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000').split(',').map((o) => o.trim()),
  rateLimits: {
    general: {
      windowMs: Number(process.env.RATE_LIMIT_GENERAL_WINDOW_MS ?? '900000'),
      max: Number(process.env.RATE_LIMIT_GENERAL_MAX ?? '100'),
    },
    auth: {
      windowMs: Number(process.env.RATE_LIMIT_AUTH_WINDOW_MS ?? '900000'),
      max: Number(process.env.RATE_LIMIT_AUTH_MAX ?? '10'),
    },
  },
};

async function startServer(port: number) {
  try {
    const deps = { prisma, config };
    const app = createApp(deps);

    const server = createServer(app);
    server.listen(port, () => {
      console.log(`🚀 Yvonne API listening on http://localhost:${port}`);
      console.log(`🔗 Health check: http://localhost:${port}/healthz`);
    });

    // Graceful shutdown
    const signals: string[] = ['SIGTERM', 'SIGINT'];
    for (const signal of signals) {
      process.on(signal, async () => {
        console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
        try {
          await prisma.$disconnect();
          server.close(() => {
            console.log('🔌 Server closed');
            process.exit(0);
          });
        } catch (err) {
          console.error('Error during shutdown:', err);
          process.exit(1);
        }
      });
    }
  } catch (err) {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
  }
}

const PORT = Number(process.env.PORT ?? 3000);
startServer(PORT);
