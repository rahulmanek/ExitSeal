# ExitSeal — Zero-Trust Employee Offboarding Automation Platform

**ExitSeal** is a production-grade, multi-tenant employee exit and lifecycle automation platform built to eliminate orphaned accounts, automate data handoffs, discover shadow SaaS and OAuth grants, enforce dual-control safeguards, manage endpoint MDM lock/wipe and legal holds, and emit cryptographically verifiable audit trails.

## Core Capabilities

- **7 Lifecycle Workflows**: Planned Resignation (timezone-aware local cutoff + holding period), Immediate Termination (Kill-Switch), Contractor Expiration, Internal Transfer (role/group diff), Leave of Absence (reversible freeze), Rehire Restore, and Legal Hold Freeze.
- **20 Honest SaaS, IdP, Cloud, MDM, HRIS, ChatOps & ITSM Connectors**: Microsoft Entra ID / M365, Google Workspace, Okta, Slack, GitHub, GitLab, Zoom, Salesforce, Atlassian Guard, AWS IAM / Identity Center, 1Password Business, Microsoft Intune, Jamf Pro, BambooHR, Workday, Rippling, Slack Block Kit, Microsoft Teams, Jira, and ServiceNow — with explicit capability matrices and automatic `manual_required` fallback tasks when an API or plan tier does not support an action.
- **Shadow SaaS & Residual Access Scanner**: Agentless OAuth/AI-tool/API-key/shared-account discovery plus automated post-offboarding verification scans.
- **Zero-Trust Multi-Tenant Security**: Strict `tenant_id` isolation, per-tenant AES-256-GCM Data Encryption Keys (DEKs) with live key rotation, `scrypt` password hashing, mandatory RFC 6238 TOTP MFA, CIDR IP allowlists, Redis brute-force rate limiting, optional Cloudflare Turnstile verification, and an HMAC-SHA256 hash-chained audit ledger (`GET /api/v1/audit/verify`).
- **Dual-Control & Compliance Certificates**: Two-admin approval gates for destructive deletes, MDM wipes, and shared credential rotation, plus signed SOC2-ready JSON compliance certificates.

---

## Server & Hosting Requirements

Any VPS or panel (Custom Panel, Coolify, CyberPanel, CloudPanel + external Postgres, or bare Ubuntu/Debian) needs:

| Requirement | Version / Details | Notes |
| :--- | :--- | :--- |
| **Node.js** | `>= 22.0.0` (LTS v22 recommended) | Runs Next.js web server + background worker |
| **pnpm** | `12.x` (`corepack enable` or `npm i -g pnpm@12`) | Monorepo package manager |
| **PostgreSQL** | `15+` or `16+` (1 dedicated database) | **Required in production** (MySQL/MariaDB is not compatible) |
| **Redis** | `7.x` (`maxmemory-policy noeviction` recommended) | Required for BullMQ durable queues, locks & rate limiting |
| **Process Manager** | PM2 (`ecosystem.config.cjs`), systemd, or Panel Node Runner | Must keep **2 processes** running: Web + Worker |
| **Reverse Proxy** | Nginx / Caddy / Traefik with SSL (HTTPS) | Proxies `https://your-domain` → `http://127.0.0.1:3000` |

> **Port Security:** ExitSeal binds the web server to `127.0.0.1:3000` (loopback only). Do **not** expose ports `3000`, `5432` (PostgreSQL), or `6379` (Redis) to the public internet.

---

## Production Deployment Guide

Deploying ExitSeal follows the same clean flow as deploying Laravel or WordPress:

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
pnpm install --frozen-lockfile
```

### 2. Configure `.env`

```bash
cp .env.example .env
```

Generate three strong 32-byte hex secrets:

```bash
openssl rand -hex 32   # use for EXITSEAL_MASTER_KEK
openssl rand -hex 32   # use for EXITSEAL_AUDIT_HMAC_SECRET
openssl rand -hex 32   # use for EXITSEAL_SESSION_SECRET
```

Edit `.env` and set your production values:

```env
DATABASE_URL=postgres://exitseal_user:STRONG_PASSWORD@127.0.0.1:5432/exitseal
REDIS_URL=redis://127.0.0.1:6379
BULLMQ_PREFIX=exitseal

EXITSEAL_MASTER_KEK=<64-char-hex-from-openssl>
EXITSEAL_AUDIT_HMAC_SECRET=<64-char-hex-from-openssl>
EXITSEAL_SESSION_SECRET=<64-char-hex-from-openssl>

EXITSEAL_DEPLOYMENT_MODE=multi_tenant
EXITSEAL_ENABLE_SANDBOX_TARGETS=false

NEXT_PUBLIC_APP_URL=https://exitseal.yourdomain.com
PORT=3000
ALLOW_INSECURE_LOCAL_COOKIE=false
```

> **Important:** Back up `EXITSEAL_MASTER_KEK` and `EXITSEAL_AUDIT_HMAC_SECRET` securely. Losing `EXITSEAL_MASTER_KEK` makes stored tenant connector credentials unreadable.

### 3. Run Database Migrations

```bash
pnpm db:migrate
```

### 4. Bootstrap Your Production Workspace & Owner Account

Unlike the dev seeder, `pnpm db:bootstrap` creates **only** your organization, security policy defaults, connector catalog, and first `OWNER` login (no fake employees or test runs):

```bash
pnpm db:bootstrap -- \
  --slug your-company \
  --name "Your Company Inc." \
  --region us-east \
  --email owner@yourcompany.com \
  --owner-name "Security Admin" \
  --password "ReplaceWithStrongPassword123!"
```

By default `requireAdminMfa` is enabled (`true`), so your first login will prompt you to scan the **ExitSeal** QR code with an authenticator app and save your backup recovery codes.

### 5. Build for Production

```bash
pnpm build
```

### 6. Start Web & Background Worker (2 Processes)

Using PM2 with the included [ecosystem.config.cjs](ecosystem.config.cjs):

```bash
pm2 start ecosystem.config.cjs
pm2 save
```

Or in your hosting panel's process manager, define two supervised Node/pnpm processes in the project root:

1. **Web Console & API**: `pnpm start:web` (listens on `127.0.0.1:${PORT:-3000}`)
2. **Durable Workflow Worker**: `pnpm start:worker` (processes BullMQ queues, holding-period timers, and lease recovery)

### 7. Reverse Proxy & Verification

Point your HTTPS Nginx/Caddy/panel site to `http://127.0.0.1:3000`, passing `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto $scheme`, then verify:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Expected response: HTTP `200` with `"service":"exitseal-web"`, `"postgres":true`, and `"redis":true`.

---

## Local Development & Sandbox Testing

For local development without an external PostgreSQL server (uses local PGlite socket parity on port `5433` + local Redis on `6379`):

```bash
cp .env.example .env
pnpm install
pnpm dev
```

`pnpm dev` launches the local PostgreSQL socket server, applies schema migrations, seeds pilot demo tenants, optionally starts the local HTTP sandbox connector server on `:4010` (`EXITSEAL_ENABLE_SANDBOX_TARGETS=true`), starts the BullMQ worker, and starts the Next.js dev server at `http://127.0.0.1:3000`.

Seeded local development accounts (`Acme Cloud Technologies`):
- **Owner (Acme + MSP access to Nordic)**: `alex.mercer@acmecloud.io` / `ExitSealAdmin!2026`
- **SecOps Admin 2 (Dual-Control)**: `priya.nair@acmecloud.io` / `ExitSealSecOps!2026`
- **IT Operator**: `jordan.lee@acmecloud.io` / `ExitSealOperator!2026`
- **Read-Only SOC2 Auditor**: `elena.rostova@acmecloud.io` / `ExitSealAuditor!2026`

Run the automated test & verification suite:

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
