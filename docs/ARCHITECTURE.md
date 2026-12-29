# ExitSeal — Architecture, Blueprint Audit & Implementation Plan

## 1. Blueprint Audit: Gaps, Contradictions & Real-World Technical Risks

This document evaluates the *Automated Offboarding Platform: Founder's Research & Blueprint* against real-world 2026 SaaS APIs, security engineering standards, and operational constraints.

### 1.1 Internal Blueprint Contradictions
1. **Single-Tenant vs. Multi-Tenant SaaS**:
   - Page 7 describes a *"Single-tenant admin console"*, while Pages 7, 11, and 12 mandate `tenant_id` isolation on every table, per-tenant KMS keys, multi-tenant SaaS architecture, and Page 8 adds Multi-Org/MSP workflows and an Enterprise self-host option.
   - **Decision**: Implement strict **multi-tenant isolation by default** (`tenant_id` scoping across every query, tenant-scoped RBAC, per-tenant AES-256-GCM DEKs, and MSP parent/child workspace switching), plus an explicit `EXITSEAL_DEPLOYMENT_MODE=self_hosted` mode for on-prem single-org customers.
2. **Scope Priority Contradictions**:
   - Page 7 includes **Salesforce** and **Atlassian/JIRA** in Day-0 MVP and Page 9 marks **AWS IAM/SSO** as High Priority (v1), yet Page 10's summary matrix labels them `N (tier1)`.
   - Page 5 states *"we are not doing onboarding yet"*, yet Page 6 requires **Internal Transfer/Role Change ("Mover")** provisioning and **Rehiring ("Reassemble")** restoration.
   - **Decision**: Deliver the **complete advanced V1**—incorporating core + differentiating + enterprise workflow capabilities (including Mover, LOA Freeze, Rehire Snapshot Restore, Legal Hold, MDM, Shadow SaaS Discovery, OAuth Revocation, Shared Account Rotation, Dual Control, Risk Scoring, Timezone Scheduling, REST API, and CLI) without artificially stripping features.
3. **Unified Codebase vs. Serverless Split**:
   - Page 11 suggests Next.js on Vercel for unified front+back, while Page 12 introduces a separate Express API, Temporal workers, and Redis/BullMQ. Serverless runtimes cannot sustain persistent workflow workers or connection pools cleanly, and splitting auth across NextAuth + Express risks session drift.
   - **Decision**: Build a unified **TypeScript pnpm monorepo** (`apps/web`, `apps/worker`, `packages/*`) where Next.js 16 serves the Admin Console and `/api/v1/*` REST API under one unified Auth/RBAC/Audit boundary, and `apps/worker` executes durable background orchestration.

### 1.2 Real-World API Constraints & Anti-Mock Guarantees
No connector ever fakes success or silently ignores an unsupported API:

| System | Blueprint Assumption | Real-World API Constraint (2026) | Platform Handling |
| :--- | :--- | :--- | :--- |
| **Slack** | SCIM deactivates users; non-SCIM uses Admin API; remove all channels in 1 call. | SCIM requires Business+ / Enterprise Grid and cannot deactivate Primary Owners or bots. `admin.users.deactivate` requires Enterprise Grid. Free/Pro plans have **no deactivation API**. Channel removal is per-channel (`conversations.kick`, rate-limited). | Probe plan tier; enforce 2 req/s SCIM throttling; execute per-channel removal with backoff; route Free/Pro or Primary Owner cases into `MANUAL_ACTION_REQUIRED` with runbook instructions. |
| **Microsoft Entra / M365 / Exchange** | Graph disables user, revokes refresh tokens, removes licenses, and **converts mailbox to shared**. | Graph handles `accountEnabled=false`, `revokeSignInSessions`, license removal, and `oauth2PermissionGrants` deletion. **Graph has NO endpoint to convert a mailbox to Shared**—only Exchange Online PowerShell (`Set-Mailbox -Type Shared`) or EAC does this. Existing access tokens can persist up to ~1h unless CAE is enabled. | Execute Graph actions strictly (`disable` -> `revokeSignInSessions` -> `removeLicenses` -> `revokeOAuthGrants`); emit an Exchange PowerShell/manual handoff task for Shared Mailbox conversion rather than faking Graph support. |
| **Google Workspace** | Suspend user, forward emails, transfer Drive ownership, remove groups, revoke OAuth. | **Deleting before transferring breaks DWD impersonation.** Drive `transferOwnership` fails on files inside **Shared Drives**. Gmail API caps programmatic delegates at **25** (vs 1,000 UI) and external forwarding requires destination verification unless Admin routing is used. | Enforce strict DAG order (`suspend` -> `Drive/Data Transfer excluding Shared Drives` -> `Gmail delegation/routing` -> `OAuth token delete` -> holding period -> `archive/delete`). |
| **GitHub** | Remove from org/teams and revoke PATs. | Org owners can remove members (`DELETE /orgs/{org}/members/{username}`) and manage **Fine-Grained PATs** via GitHub App endpoints, **not Classic PATs** unless org policy blocks Classic PATs. Local clones/forks persist. | Revoke org membership + Fine-Grained PATs where permitted; surface explicit compliance warning & manual checklist item for Classic PAT org policy and local git clone risk. |
| **Atlassian** | Deactivate user via Atlassian Admin API. | If **Atlassian Guard SCIM** is enabled, direct Atlassian deactivation is overwritten on the next IdP sync. Deletion has a 14-day grace period. | Model upstream IdP dependency (`managedByIdp`); run IdP deactivation before Atlassian or warn/require IdP-first execution. |
| **Salesforce** | Deactivate via API. | Hard deletion of active users is disallowed; SCIM `PATCH active=false` may mangle usernames (`userid_user@...`). | Use SCIM/REST deactivation (`IsActive=false`), log mangled username state, and require explicit owner assignment for open Opportunities/Cases. |
| **Zoom** | Delete/suspend user. | Free accounts lack Admin APIs. Delete vs Disassociate behave differently for cloud recordings/scheduled meetings. | Support `disassociate` vs `delete` with `transfer_email` required when recordings/meetings exist; fall back to manual task on Free tier. |
| **1Password** | SCIM removes user & data. | Self-hosted SCIM bridge **suspends** users only; permanent deletion requires an Owner in web UI. Roles cannot be promoted/demoted via SCIM. | Execute SCIM suspension (`active=false`), then generate Owner manual deletion/vault-recovery task if permanent removal is requested. |
| **Intune / Jamf** | Wipe/lock device via Graph / Jamf REST. | Intune `retire`/`wipe` requires `DeviceManagementManagedDevices.PrivilegedOperations.All` and returns `403` when **Multi-Admin Approval (MAA)** is enabled. Jamf Classic `EraseDevice` is deprecated in favor of `/api/v1/computer-inventory/{id}/erase` with PIN. | Use modern Jamf v1/v2 APIs with PIN logging; catch Intune `403 MAA` and route to an approval-pending custody state; capture serial number and physical return confirmation. |
| **AWS IAM / SSO** | Deactivate IAM / SSO user & keys. | Organizations use either legacy IAM Users (access keys + login profile + attached policies) or **IAM Identity Center** (`identitystore:UpdateUser` `active=false` + `sso-admin` permission set assignments). | Support both IAM and Identity Center via STS AssumeRole least-privilege credentials, disabling keys before deletion. |

### 1.3 Security, Audit & Workflow Improvements
1. **Tamper-Evident Audit Ledger**: Every mutation writes an append-only record containing `sequence_num`, `prev_hash`, `payload_hash` (SHA-256), and `signature` (HMAC-SHA256) per tenant, verifiable at any time via `/api/v1/audit/verify` and the CLI.
2. **Envelope Encryption**: Per-tenant Data Encryption Keys (DEKs) encrypted with a Master KEK (`EXITSEAL_MASTER_KEK` or KMS provider), AES-256-GCM authenticated encryption for all connector credentials, HR webhook secrets, and TOTP secrets, with key version tracking and live key rotation.
3. **Real MFA & Auth Controls**: Argon2/scrypt password hashing, RFC 6238 TOTP MFA (QR provisioning + hashed backup recovery codes) mandatory for Admin/Owner actions, HTTP-only signed/DB-backed sessions, CIDR IP allowlist middleware, Redis-backed brute-force rate limiting, and explicit Turnstile CAPTCHA integration (disabled unless keys are configured—never mocked).
4. **Durable Workflow Engine Without External Temporal Server Dependency**:
   - Implemented via PostgreSQL transactional state machine + step ledger + **BullMQ (Redis)** worker queues + distributed step leases + exponential backoff + timezone-aware cron/delay scheduler + human signal gates (`APPROVAL_WAIT`, `DUAL_CONTROL_WAIT`, `HOLDING_PERIOD`, `MANUAL_REMEDIATION`, `LEGAL_HOLD_PAUSE`).
   - Abstracted behind `WorkflowOrchestrator` so an external Temporal cluster adapter can be plugged in later without changing workflow business logic.
5. **Legal Hold vs. GDPR Right-to-Erasure**: Legal Hold takes strict precedence; active holds block automated account deletion and GDPR anonymization, exporting chain-of-custody manifests until formally released.

---

## 2. Recommended Architecture

```text
offboarding-panel/
├── apps/
│   ├── web/                  # Next.js 16 (App Router) Admin Console + REST API v1 + Webhooks
│   └── worker/               # BullMQ + PostgreSQL durable workflow executor, schedulers & sweepers
├── packages/
│   ├── db/                   # Drizzle ORM PostgreSQL schema, migrations, tenant-scoped DB helpers, PGlite socket runner
│   ├── crypto/               # AES-256-GCM envelope encryption, KMS abstraction, TOTP MFA, scrypt, HMAC hash-chain ledger
│   ├── connectors/           # 16+ real HTTP/SCIM/OAuth/SigV4 connectors, capability matrix, discovery, sandbox server
│   ├── workflow/             # 8 lifecycle workflow planners, risk scorer, dual-control gate, DAG step executor
│   └── cli/                  # `exitseal` CLI for automation, CI/CD, audit verification & residual checks
├── docs/                     # Architecture, Security Model, Connector Limitations, API & Operations guides
└── tests/                    # End-to-end integration & security regression suites
```

---

## 3. Structured Implementation Phases

1. **Phase 0**: Monorepo bootstrap, PostgreSQL/PGlite local server, complete relational schema & migrations.
2. **Phase 1**: Cryptography (envelope encryption + key rotation), auth/sessions, TOTP MFA, RBAC, IP allowlists, rate limiting, and tamper-evident audit ledger.
3. **Phase 2**: Durable workflow engine & BullMQ worker (all 8 lifecycle flows, risk heuristics, dual control, break-glass, timezone scheduling, crash recovery).
4. **Phase 3**: Full SaaS/IdP/HRIS/MDM/ChatOps connector suite + capability/fallback model + local HTTP Sandbox Test Harness.
5. **Phase 4**: Shadow SaaS Discovery, OAuth/API key revocation, privilege/shared account rotation, device MDM custody, Legal Hold vault, and residual access scanner.
6. **Phase 5**: Polished Next.js Admin Console, REST API v1, `exitseal` CLI, and comprehensive documentation.
7. **Phase 6**: Full unit, security, sandbox integration, and live browser UI verification.
