# ExitSeal — Zero-Trust Employee Offboarding Automation Platform

**ExitSeal** is a lightweight, production-grade, multi-tenant employee exit and lifecycle automation platform built to eliminate orphaned accounts, automate data handoffs, discover shadow SaaS and OAuth grants, enforce dual-control safeguards, manage endpoint MDM lock/wipe and legal holds, and emit cryptographically verifiable audit trails.

Works natively with standard **`node` + `npm` + `npx`** — no `pnpm` or external setup scripts needed.

---

## WordPress-Style Browser Setup (CloudPanel / Shared Hosting / VPS)

You do **not** need to edit `.env` or generate secrets manually:

1. Create a **Node.js 22** site (or open your app directory) and run:
   ```bash
   git clone https://github.com/rahulmanek/ExitSeal.git .
   npm install
   npm run build
   npm start
   ```
   *(In CloudPanel or hosting panels with Build/Start fields: Build = `npm install && npm run build`, Start = `npm start`)*
2. Open **`https://your-domain/setup`** in your browser:
   - **Step 1:** Paste your PostgreSQL connection string (local Postgres, Neon, or Supabase), choose **1-Process Mode** (no Redis required) or **Redis**, and click **Test & Save** — ExitSeal auto-generates 256-bit security keys into `.env` and runs schema migrations.
   - **Step 2:** Create your Organization & Owner account. `/setup` automatically locks itself once created.

> **Tip:** On shared hosting that sleeps idle Node processes between visits, set `EXITSEAL_CRON_SECRET` in `.env` and add a 5-minute panel cron calling `POST https://your-domain/api/internal/cron` with header `Authorization: Bearer $EXITSEAL_CRON_SECRET`.

---

## Dedicated VPS Two-Process Mode (Optional — with Redis + PM2)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install
npm run setup         # interactive CLI option if preferred
pm2 start ecosystem.config.cjs
pm2 save
```

---

## Docker Compose (Optional — VPS / Coolify / Dokploy)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npx tsx scripts/setup.ts --skip-migrate --skip-build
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
