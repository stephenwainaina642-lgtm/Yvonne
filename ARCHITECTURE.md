# Architecture

This document describes the Yvonne AI architecture at a high level. It is intentionally a map, not a specification; code is the source of truth.

## Layers

1. **Domain packages** (`packages/*`) — pure, testable logic:
   - `@yvonne/database` — Prisma schema, migrations, seeds, system roles.
   - `@yvonne/validation` — Zod request schemas.
   - `@yvonne/permissions` — permission catalog and policy evaluation (`AUTO` | `REQUIRES_APPROVAL` with execution classes A / B / C).
   - `@yvonne/payroll-engine` — payroll math.
   - `@yvonne/agent-core` — agent runtime: prompt building, tool execution, deterministic fallback, approval hooks.
   - `@yvonne/shared` — errors, decimals, date helpers.
2. **Integrations** (`integrations/*`) — provider SDKs: nexaPOS, Gmail, Outlook, banking.
3. **API** (`apps/api`) — Express 5 app factory (`createApp`), middleware chain (helmet, CORS allowlist, rate limits, cookie parsing, tenant resolution, authentication, CSRF double-submit), routers for auth, organizations, accounting, sales, purchases, expenses, payroll, tax, billing, integrations, communications, voice, assistant, audit.
4. **Worker** (`apps/worker`) — polls sync jobs, processes nexaPOS pulls, expires pending approval requests / invitations, changes trialing subscriptions to CANCELED.
5. **Web** (`apps/web`) — Next.js App Router shell with navigation, dashboard, Yvonne chat, voice workspace pages.
6. **Database** — PostgreSQL via Prisma; schema in `packages/database/prisma/schema.prisma`, migrations only (no schema drift).

## Request flow

```
Browser (web)
  → session cookie (yvonne_session) + CSRF cookie (yvonne_csrf)
  → API (Express) → authenticate (session/API token) → tenant resolution (X-Business-Id)
  → RBAC permission check → route handler
  → Zod validation → Prisma (transaction where needed)
  → audit log + business invariants
```

Voice flow: the web voice workspace talks to the Realtime API through the API; tool calls are executed by the agent runtime with the same permission and execution-class gates as the text channel. Interruption and transcript handling live in the voice integration layer.

## Accounting invariants

- Every posting creates a balanced journal entry (debits = credits) inside a transaction.
- Posted journals are immutable; only reversal entries can correct them.
- Payroll runs, expenses, tax and email sends follow the approval model: policy decides AUTO vs REQUIRES_APPROVAL; class C actions are executed only after a different human approves.
- Tenant isolation: every query is scoped by organization/business ids from the resolved tenant.

## Environments

Each workspace reads `.env` files. `.env.example` at the repo root documents the required variables. Secrets are never committed.
