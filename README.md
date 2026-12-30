# ExitSeal

**Zero-Trust Employee Offboarding & Identity Lifecycle Automation Platform**

ExitSeal orchestrates employee departures, access revocations, data handoffs, device lock/wipe workflows, shadow SaaS discovery, and compliance verification across identity providers, cloud infrastructure, endpoint management, and enterprise SaaS.

---

## Core Architecture

- **Strict Multi-Tenant Isolation**: Every query, workflow execution, approval gate, and encryption operation is scoped to an authenticated tenant context with transaction-local PostgreSQL tenant tagging (`app.current_tenant_id`).
- **Envelope Encryption & Key Rotation**: Each tenant holds an isolated 256-bit Data Encryption Key (DEK) wrapped by a master KEK (`EXITSEAL_MASTER_KEK`) using AES-256-GCM with tenant- and purpose-bound Additional Authenticated Data (AAD), supporting zero-downtime live key rotation.
- **Tamper-Evident Audit Ledger**: All state transitions write sequence-locked, SHA-256 hash-chained, HMAC-SHA256-signed records verifiable on demand (`GET /api/v1/audit/verify`).
- **Honest Connector Execution**: Integrates across 20 IdP, SaaS, Cloud, MDM, HRIS, ChatOps, and ITSM providers with explicit capability profiles. Unsupported vendor APIs or plan-tier restrictions route deterministically into operator-tracked `manual_required` remediation tasks rather than silent failures.
- **Dual-Mode Execution Engine**: Runs either as a self-contained single Node.js process (embedded bounded-concurrency queue + PostgreSQL state machine) or horizontally scaled with Redis 7 + BullMQ workers.

---

## Capabilities

| Domain | Scope |
| :--- | :--- |
| **Lifecycle Orchestration** | Planned Resignation (timezone-aware local cutoffs + holding periods), Immediate Termination (Kill-Switch), Contractor Expiration, Internal Transfer (group/role delta), Leave of Absence Freeze, Rehire Snapshot Restore, Legal Hold Freeze |
| **Identity & Access** | Entra ID / M365, Google Workspace, Okta, Slack, GitHub, GitLab, Zoom, Salesforce, Atlassian Guard, AWS IAM & Identity Center (SigV4), 1Password Business |
| **Discovery & Residual Scans** | OAuth grant enumeration, AI/shadow SaaS detection, API key & shared-credential rotation flags, post-exit residual access verification |
| **Endpoints & Legal Custody** | Microsoft Intune MDM, Jamf Pro MDM, multi-admin approval (MAA) exception handling, chain-of-custody manifests, GDPR erasure guard against active legal holds |
| **Security & Governance** | `scrypt` authentication, RFC 6238 TOTP MFA + recovery codes, 5-role RBAC (`OWNER`, `ADMIN`, `OPERATOR`, `APPROVER`, `AUDITOR`), CIDR IP allowlists, dual-control approvals, SOC2-ready completion certificates |

---

## Requirements

- **Node.js** `>= 22.0.0` (bundled `npm` / `npx`)
- **PostgreSQL** `>= 15.0`
- **Redis** `>= 7.0` *(optional; enables distributed BullMQ worker processes)*

---

## Production Deployment

### 1. Single-Node Deployment (Standard `npm`)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install
npm run build
npm start
```

Open `https://<your-domain>/setup` to complete guided initialization:

1. **Infrastructure Configuration**: Validate your PostgreSQL connection, select single-process or Redis-backed queueing, auto-generate 256-bit cryptographic secrets (`EXITSEAL_MASTER_KEK`, `EXITSEAL_AUDIT_HMAC_SECRET`, `EXITSEAL_SESSION_SECRET`), write `.env` (`0600`), and apply Drizzle schema migrations.
2. **Workspace Provisioning**: Create the initial organization and `OWNER` administrator account.

Once provisioned, `/setup` locks permanently (`403`).

### 2. Dedicated Multi-Process Deployment (Redis + PM2)

For high-throughput workloads with an isolated background worker process:

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install
npm run setup        # configures .env (PostgreSQL + Redis), migrates, and builds
pm2 start ecosystem.config.cjs
pm2 save
```

### 3. Container Deployment (Docker Compose)

```bash
git clone https://github.com/rahulmanek/ExitSeal.git
cd ExitSeal
npm install && npx tsx scripts/setup.ts --skip-migrate --skip-build
docker compose up -d --build
```

---

## Reverse Proxy & Operations

- **Network Binding**: Production web processes bind strictly to loopback (`127.0.0.1:${PORT:-3000}`). Terminate TLS at your reverse proxy (Nginx, Caddy, or load balancer) and forward `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto`. Never expose PostgreSQL (`5432`), Redis (`6379`), or Node ports publicly.
- **Health Probe**: `GET /api/health` validates database and queue readiness (`200 ok` / `503 degraded`).
- **Scheduled Sweep Trigger**: Environments that suspend idle processes may invoke `POST /api/internal/cron` every 5 minutes with `Authorization: Bearer <EXITSEAL_CRON_SECRET>`.
- **Key Management**: Back up `EXITSEAL_MASTER_KEK` and `EXITSEAL_AUDIT_HMAC_SECRET` in an external secrets manager. Loss of the master KEK renders stored tenant DEKs and connector credentials unrecoverable.

---

## Local Development & Verification

Local development includes an embedded PGlite PostgreSQL wire server on `:5433` with idempotent sample tenants (`npm run db:seed`), optional local HTTP connector harness (`EXITSEAL_ENABLE_SANDBOX_TARGETS=true`), and hot-reload Next.js + BullMQ workers:

```bash
cp .env.example .env
npm install
npm run dev
```

Run verification suite:

```bash
npm run typecheck
npm run build
npm test
```

---

## Documentation

- [Architecture & Technical Decisions](docs/ARCHITECTURE.md)
- [Security, Cryptography & Audit Model](docs/SECURITY.md)
- [Connector Capability Matrix & API Constraints](docs/CONNECTORS.md)
- [REST API v1 & CLI Reference](docs/API.md)
