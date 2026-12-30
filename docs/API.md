# REST API v1 & CLI Reference

## Authentication
- **Browser Console**: HTTP-only `exitseal_session` cookie via `POST /api/auth/login` + optional `POST /api/auth/mfa/verify`.
- **Automation / CLI**: Pass `X-API-Key: es_live_...` or `Authorization: Bearer es_live_...`.

## Core Endpoints
- `GET /api/health` — Database & Redis readiness probe.
- `GET /api/v1/dashboard` — Executive KPIs, active runs, exception count, recent audits.
- `GET, POST /api/v1/employees` — List or create workforce directory records.
- `POST /api/v1/employees/:id/gdpr-purge` — GDPR anonymization (blocked if under Legal Hold).
- `GET, POST /api/v1/runs` — List or trigger any of the 7 lifecycle workflows (`planned_resignation`, `immediate_termination`, `contractor_expiration`, `internal_transfer`, `leave_of_absence`, `rehire_reassemble`, `legal_hold_freeze`).
- `GET, DELETE /api/v1/runs/:id` — Inspect DAG tasks/residuals or cancel a run.
- `GET /api/v1/runs/:id/certificate` — Export signed SOC2 compliance completion certificate JSON.
- `POST /api/v1/tasks/:id/remediate` — Mark manual task resolved, retry step, or skip with audit note.
- `GET /api/v1/approvals` & `POST /api/v1/approvals/:id/decide` — Approve/reject gates (enforces distinct admins for dual control).
- `GET, PUT /api/v1/integrations` & `POST /api/v1/integrations/:provider/test` — Configure AES-256-GCM encrypted connectors and test connectivity.
- `GET /api/v1/discovery`, `POST /api/v1/discovery/scan`, `POST /api/v1/discovery/:id/resolve` — Shadow SaaS, OAuth, API key, and first-user/shared account discovery & revocation.
- `GET /api/v1/devices`, `POST /api/v1/devices/:id/command`, `POST /api/v1/devices/:id/return` — MDM lock/wipe and physical asset return custody.
- `GET, POST /api/v1/legal-holds`, `POST /api/v1/legal-holds/:id/release` — Place/release legal holds and view chain-of-custody manifests.
- `GET /api/v1/audit`, `GET /api/v1/audit/verify` — Inspect and cryptographically verify the tamper-evident hash chain.
- `GET, PATCH, POST /api/v1/security` — Manage IP allowlist, MFA/Break-Glass policies, DEK key rotation, and API keys.
- `POST /api/webhooks/hris/:provider?tenant=<slug>` — HMAC-verified inbound BambooHR/Workday/Rippling triggers.
- `POST /api/webhooks/chatops/slack?tenant=<slug>` — `X-Slack-Signature`-verified Slack approval callbacks.

## CLI Usage
```bash
export EXITSEAL_API_URL=http://127.0.0.1:3000
export EXITSEAL_API_KEY=es_live_...

npm run cli -- health
npm run cli -- employees list
npm run cli -- run trigger --employee-id <uuid> --type immediate_termination --delegate manager@company.io
npm run cli -- audit verify
npm run cli -- audit certificate <runId>
npm run cli -- discovery-scan
```
