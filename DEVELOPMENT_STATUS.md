# Development Status

This file is an honest account of what is implemented, tested, and verified in this repository. It is updated as work progresses.

## Implemented and unit-tested (verified locally)

- Prisma schema + initial migration applied to `yvonne_dev`; dev DB seeded with system roles and subscription plans.
- Shared packages with unit tests: `@yvonne/database`, `@yvonne/validation`, `@yvonne/permissions`, `@yvonne/payroll-engine`, `@yvonne/agent-core`, `@yvonne/shared`, plus provider integration packages (nexaPOS, Gmail, Outlook, banking) — 16 test files / 106 tests pass via `npm run test:unit`.
- API foundation tests (register/login/CSRF/duplicate handling, 7 tests), Gmail OAuth start/callback tests (3 tests), webhook ingestion tests (signature verification, balanced journal creation, idempotent replay, 2 tests), and voice API tests (capability catalog, env-gated realtime session, CSRF enforcement, voice tool execution, 4 tests) pass against the `yvonne_test` database via `npm run test:api` (16/16 total).
- API route modules (typechecked): auth, organizations, accounting (journals, accounts, periods, reports), sales, purchases, expenses, payroll (employees, runs, approve), tax (rates, returns, compliance tasks), billing (plans, subscription, usage, payments), integrations (CRUD, encrypted credentials, webhook secret), audit, communications (email accounts, conversations, message send), voice (session create/list/get/end), assistant (turn, sessions, messages).
- Worker: nexaPOS sync job processing, PENDING approval/request and invitation expiry, trialing → CANCELED transitions.
- Voice workspace (`apps/web/src/app/voice/page.tsx`) implements the `@yvonne/voice` state machine, EN/Swahili selector, voice selector, transcript with approval notices, explicit microphone consent, WebRTC Realtime handshake via env-gated ephemeral sessions, and browser SpeechRecognition/SpeechSynthesis fallback. API endpoints: `/api/v1/voice/realtime-session`, `/api/v1/voice/tool-call`, `/api/v1/voice/tools`.
- CSRF double-submit guard is mounted on cookie-authenticated mutations; the web login/register flow stores the CSRF token for the API client.

## Not verified / environment-gated

- Live provider calls (OpenAI Realtime, Gmail/Outlook OAuth, nexaPOS, Stripe) require real credentials; they are wired through env-gated code paths and are **not** exercised in this environment.
- OAuth start/callback flows for Gmail/Outlook (`/api/v1/communications/oauth/:provider/start` and `/callback`) are implemented with signed OAuth state and encrypted token storage; live provider token exchange is covered with a mocked fetch in tests.
- The app shell renders 18 navigation links, but only `/` (landing), `/login`, `/register`, `/dashboard`, `/chat` and `/voice` have pages; the remaining links (invoices, bills, approvals, etc.) have working API routes but no dedicated web pages yet.
- Production deployment (Docker, CI pipeline) is not set up.

## Environment problems encountered and resolved

- Local `postgresql-x64-18` stopped after a harness/server restart, leaving orphaned `postgres.exe` processes and 135 old log files in `C:\Program Files\PostgreSQL\18\data\log`. Startup fsyncs every file (~23 min), causing `Start-Service` timeouts. Resolved by terminating orphaned processes, pruning old log files, and pointing local gitignored `.env` files at the configured port `5433` (see `postgresql.conf`). API tests now pass 9/9.
- `psql.exe` commands time out/cancel in this shell; Prisma CLI scripts (run via Node with `DATABASE_URL` injected) work reliably instead.
- PowerShell in this environment rejects `&&`, `head`, `tail`, `wc`; single commands or file redirection are required.

## Known limitations

- Some route handlers are intentionally minimal while the corresponding provider integrations are pending; they fail loudly (structured errors) rather than pretending to work.
- Docs are maintained at the repository root (README, ARCHITECTURE, DEVELOPMENT_STATUS).
