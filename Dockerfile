# Yvonne API (production build)
# Build: docker build -t yvonne-api .
# Run:   docker run --env-file .env -p 4000:4000 yvonne-api
FROM node:20-slim AS base
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/agent-core/package.json packages/agent-core/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/email/package.json packages/email/package.json
COPY packages/payroll-engine/package.json packages/payroll-engine/package.json
COPY packages/permissions/package.json packages/permissions/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/validation/package.json packages/validation/package.json
COPY packages/voice/package.json packages/voice/package.json
COPY integrations/gmail/package.json integrations/gmail/package.json
COPY integrations/microsoft/package.json integrations/microsoft/package.json
COPY integrations/nexapos/package.json integrations/nexapos/package.json
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run db:generate -w @yvonne/database
RUN npm run build -w @yvonne/api

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages ./packages
COPY --from=build /app/integrations ./integrations
COPY --from=build /app/apps/api ./apps/api
WORKDIR /app/apps/api
EXPOSE 4000
CMD ["node", "dist/index.js"]
