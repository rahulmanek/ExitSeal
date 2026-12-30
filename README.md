# ExitSeal — Zero-Trust Employee Offboarding Automation Platform

**ExitSeal** is a lightweight, production-grade, multi-tenant employee exit and lifecycle automation platform built to eliminate orphaned accounts, automate data handoffs, discover shadow SaaS and OAuth grants, enforce dual-control safeguards, manage endpoint MDM lock/wipe and legal holds, and emit cryptographically verifiable audit trails.

## Architecture & Efficiency

- **Next.js 16 Standalone Server (`apps/web`)**: Minimal server trace (`~45 MB`) with lazy-loaded admin tabs and O(1) SQL aggregate dashboard queries.
- **Pre-Bundled Node 22 Worker (`apps/worker`)**: Single ESM bundle (`node dist/index.mjs`) with zero TypeScript/compiler overhead in production RAM, batched lease recovery, and BullMQ Redis queues.
- **PostgreSQL 15+ & Redis 7+**: Multi-tenant isolation, AES-256-GCM per-tenant DEKs, RFC 6238 TOTP MFA, CIDR IP allowlists, and HMAC-SHA256 hash-chained audit logs.

---

## Option A: 1-Command Docker Compose (Fastest — Ideal for VPS / Coolify / Dokploy)

Runs **Web + Worker + PostgreSQL 16 + Redis 7** in isolated Alpine containers:

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
pnpm setup --skip-migrate --skip-build   # auto-generates .env secrets (or set manually)
docker compose up -d --build
```

Then open **`https://your-domain/setup`** (or `http://127.0.0.1:3000/setup`) to create your workspace and Owner account in the browser — migrations run automatically on first visit.

---

## Option B: Direct VPS / Node.js Hosting (PM2 / Custom Panel / Bare Linux)

### Requirements
- **Node.js** `>= 22.0.0` + **pnpm** `12.x`
- **PostgreSQL** `15+` (or `16+`)
- **Redis** `7+` (`maxmemory-policy noeviction` recommended)

### 2-Minute Setup

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
pnpm install --frozen-lockfile --prod=false
pnpm setup        # interactively writes .env with random 256-bit secrets, migrates & builds
pm2 start ecosystem.config.cjs
pm2 save
```

Open **`https://your-domain/setup`** in your browser to finish creating your Organization & Owner account via the **First-Run Web Setup Wizard** (zero manual CLI flags needed; `/setup` automatically locks once created).

> Prefer scripted headless setup instead of `/setup`? Run:
> ```bash
> pnpm db:bootstrap -- --slug my-org --name "My Org" --email admin@myorg.com --password "StrongPassword123!"
> ```

### Reverse Proxy (Nginx / Caddy / Hosting Panel)

Point your HTTPS site to `http://127.0.0.1:3000` (ExitSeal binds strictly to loopback by default). Never expose ports `3000`, `5432`, or `6379` publicly. Health check:

```bash
curl -s http://127.0.0.1:3000/api/health
```

---

## Local Development & Tests

Zero external PostgreSQL needed in dev — `pnpm dev` starts local PGlite socket parity (`:5433`), seeds demo tenants, starts the BullMQ worker, and serves `http://127.0.0.1:3000`:

```bash
cp .env.example .env
pnpm install
pnpm dev
```

Run verification suite:

```bash
pnpm typecheck
pnpm build
pnpm test
```

## Documentation

- [Architecture & Blueprint Audit](docs/ARCHITECTURE.md)
- [Security, Encryption & Audit Model](docs/SECURITY.md)
- [Connectors & Real-World API Limitations](docs/CONNECTORS.md)
- [REST API v1 & CLI Reference](docs/API.md)
