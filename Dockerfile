# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/
COPY packages/cli/package.json ./packages/cli/
COPY packages/connectors/package.json ./packages/connectors/
COPY packages/crypto/package.json ./packages/crypto/
COPY packages/db/package.json ./packages/db/
COPY packages/workflow/package.json ./packages/workflow/

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV PG_POOL_MAX=5

RUN addgroup -S exitseal && adduser -S exitseal -G exitseal

COPY --from=builder --chown=exitseal:exitseal /app/apps/web/.next/standalone ./
COPY --from=builder --chown=exitseal:exitseal /app/apps/worker/dist ./apps/worker/dist
COPY --from=builder --chown=exitseal:exitseal /app/packages/db/drizzle ./packages/db/drizzle
RUN ln -sf /app/node_modules/.pnpm/node_modules/pg /app/node_modules/pg \
 && ln -sf /app/node_modules/.pnpm/node_modules/bullmq /app/node_modules/bullmq \
 && ln -sf /app/node_modules/.pnpm/node_modules/ioredis /app/node_modules/ioredis

USER exitseal
EXPOSE 3000

CMD ["node", "apps/web/server.js"]
