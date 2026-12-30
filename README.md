# ExitSeal — Zero-Trust Employee Offboarding Automation Platform

**ExitSeal** is a lightweight, production-grade, multi-tenant employee exit and lifecycle automation platform built to eliminate orphaned accounts, automate data handoffs, discover shadow SaaS and OAuth grants, enforce dual-control safeguards, manage endpoint MDM lock/wipe and legal holds, and emit cryptographically verifiable audit trails.

Works out of the box with standard **`node` + `npm` + `npx`** — no `pnpm` or extra package manager required.

## Two Runtime Modes (Same Codebase)

1. **1-Process Mode (CloudPanel / Shared Node.js Hosting — No Redis, No Docker)**
   - Runs as a single Node.js app (`npm start` or `node apps/web/.next/standalone/apps/web/server.js`) with an embedded background queue & sweeper inside the web server.
   - Needs only **Node 22 + 1 PostgreSQL database** (local Postgres or external Neon/Supabase).
2. **Distributed 2-Process Mode (High-Scale SaaS / VPS / Docker)**
   - Runs `exitseal-web` + `exitseal-worker` backed by **Redis 7 + BullMQ** whenever `REDIS_URL` is configured.

---

## Option A: CloudPanel / Shared Node.js Hosting (Standard `npm` — No Docker, No Redis)

1. Create a **Node.js 22** site in CloudPanel (or cPanel Node.js App) and get a PostgreSQL `DATABASE_URL` (local Postgres or free managed Postgres from Neon / Supabase).
2. Clone, install, and configure in one command:
   ```bash
   git clone https://github.com/rahulmanek/ExitSeal.git .
   npm install
   npm run setup   # enter DATABASE_URL, type "none" for Redis, auto-generates secrets & builds
   ```
3. Set the site's start command to:
   ```bash
   npm start
   ```
   *(Or `node apps/web/.next/standalone/apps/web/server.js` with `HOSTNAME=127.0.0.1 PORT=3000`)*
4. Visit **`https://your-domain/setup`** in your browser to create your Organization & Owner account in 1 click.

> Optional shared-host sleep protection: set `EXITSEAL_CRON_SECRET` in `.env` and add a 5-minute panel cron job calling `POST https://your-domain/api/internal/cron` with header `Authorization: Bearer $EXITSEAL_CRON_SECRET`.

---

## Option B: Dedicated VPS with Redis + PM2 (No Docker)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install
npm run setup         # enter DATABASE_URL and REDIS_URL (e.g. redis://127.0.0.1:6379)
pm2 start ecosystem.config.cjs
pm2 save
```

Open **`https://your-domain/setup`** to finish creating your workspace in the browser.

---

## Option C: Docker Compose (VPS / Coolify / Dokploy)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install --omit=dev --ignore-scripts && npx tsx scripts/setup.ts --skip-migrate --skip-build
docker compose up -d --build
```

Open **`https://your-domain/setup`** (or `http://127.0.0.1:3000/setup`).

---

## Local Development & Tests

Zero external PostgreSQL needed in dev — `npm run dev` starts local PGlite socket parity (`:5433`), seeds demo tenants, starts the BullMQ worker, and serves `http://127.0.0.1:3000`:

```bash
cp .env.example .env
npm install
npm run dev
```

Verification suite:

```bash
npm run typecheck
npm run build
npm test
```

## Documentation

- [Architecture & Blueprint Audit](docs/ARCHITECTURE.md)
- [Security, Encryption & Audit Model](docs/SECURITY.md)
- [Connectors & Real-World API Limitations](docs/CONNECTORS.md)
- [REST API v1 & CLI Reference](docs/API.md)
