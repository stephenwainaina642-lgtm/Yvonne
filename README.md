# Yvonne AI

Yvonne AI is a multi-tenant, voice-enabled AI accounting and financial operations platform by Nexalink.

## What it is

Yvonne combines:

- **Deterministic double-entry accounting** (general ledger, chart of accounts, journals, periods, fiscal years, invoices, bills, expenses, payments, payroll, bank reconciliation).
- **RBAC with approval workflows** — execution classes A (auto), B (policy-controlled), C (human required). Agents cannot approve their own restricted actions.
- **Yvonne agent architecture** — a deterministic agent runtime with tenant-bound tools, policy simulation, approval flows, and tool execution records.
- **Real voice layer** — Realtime API integration, interruption/transcript handling, LISTENING / THINKING / SPEAKING / WAITING FOR APPROVAL / DISCONNECTED states, EN + Swahili UI language.
- **Communications** — Gmail / Outlook accounts, OAuth, conversations, email classification, drafts and controlled sends (send actions go through the approval flow).
- **Integrations** — nexaPOS (pull + parse sale events), Gmail / Outlook, banking feeds, webhook ingestion with signature verification and idempotent replay.
- **Tax modules** — Kenya jurisdiction: tax rates, tax returns, compliance tasks.
- **Billing & subscriptions** — plans, trials, usage metering, payment records.
- **Multi-tenancy** — organizations, businesses, tenants, revocable DB-backed JWT sessions, CSRF double-submit protection, API tokens, audit logs.

## Repository layout

```
apps/api        Express 5 + Zod + Prisma REST API
apps/web       Next.js (App Router) frontend
apps/worker    Background jobs (nexaPOS sync, approval expiry, invitation expiry, subscription changes)
packages/*     shared libraries (database, validation, permissions, payroll-engine, agent-core, shared, email, ...)
integrations/* provider SDKs (nexaPOS, Gmail, Outlook, ...)
prisma/        Prisma schema and migrations (packages/database/prisma)
```

## Getting started

Requirements: Node >= 20.11, npm workspaces, a PostgreSQL 18 instance. Set `DATABASE_URL`/`TEST_DATABASE_URL` to your local Postgres host/port (the `.env.example` shows 5432; some local installs use 5433).

```bash
# 1. Install dependencies
npm install

# 2. Copy .env.example to .env and fill in secrets
cp .env.example .env

# 3. Create the dev database and apply migrations
npm run db:generate
npm run db:migrate
npm run db:seed

# 4. Start the three processes
npm run dev
```

The API listens on `http://localhost:4000`, the web app on `http://localhost:3000`.

## Testing

```bash
npm run test        # unit tests (vitest) + API foundation tests
npm run typecheck   # TypeScript strict across workspaces
npm run lint        # eslint
npm run build       # build all workspaces
```

The API tests use the `yvonne_test` database (see `apps/api/.env.test`).

## Environments & secrets

Secrets are provided through `.env` files (gitignored). `.env.example` documents every required variable. Never commit real secrets.

## Compliance notes

- Posted journals are immutable; reversals are separate entries.
- Approval decisions execute by action type; a person cannot approve their own restricted action.
- The test database contains seeded system roles and subscription plans only; no fake business data is treated as live business data.

## Status

See [DEVELOPMENT_STATUS.md](./DEVELOPMENT_STATUS.md) for an honest account of what is implemented, tested, and verified.
