# Security & Compliance Model

## 1. Multi-Tenant Isolation & Envelope Encryption
- **Strict Tenant Isolation**: Every query and mutation is scoped by `ctx.activeTenantId` derived from authenticated sessions or API keys—never trusted from client request parameters. Transactions execute `SET LOCAL app.current_tenant_id` for defense-in-depth.
- **AES-256-GCM Envelope Encryption**: Each tenant receives a dedicated 256-bit Data Encryption Key (DEK) wrapped by a Master Key Encryption Key (`KmsProvider` / `EXITSEAL_MASTER_KEK`).
- **Tenant-Bound AAD**: Every encrypted connector credential, TOTP secret, and device wipe PIN uses Additional Authenticated Data (`tenant:<tenantId>:purpose:<purpose>`), ensuring ciphertext transplanted across tenants fails GCM tag verification.
- **Live Key Rotation**: Admins/Owners can rotate a tenant's DEK atomically via `POST /api/v1/security` (`{ "action": "rotate_dek" }`), re-encrypting all secrets and incrementing `dekKeyVersion` in one transaction.

## 2. Authentication, RBAC, MFA & Network Controls
- **Passwords**: `scrypt` (`N=16384, r=8, p=1`, random 16-byte salt) with `crypto.timingSafeEqual`.
- **RFC 6238 TOTP MFA**: Native HMAC-SHA1 6-digit TOTP with QR provisioning, replay-step rejection (`totpLastAcceptedStep`), and 8 single-use hashed recovery codes. When `requireAdminMfa` is enabled, `OWNER` and `ADMIN` accounts cannot access tenant resources until TOTP MFA is enrolled and verified.
- **RBAC**: Five distinct roles (`OWNER`, `ADMIN`, `OPERATOR`, `APPROVER`, `AUDITOR`). `AUDITOR` is strictly read-only across runs, logs, and certificates; `OPERATOR` cannot self-approve dual-control operations or alter security settings.
- **Network & Abuse Controls**:
  - Per-tenant IPv4/IPv6 CIDR allowlists (`ipAllowlist`).
  - Redis sliding-window login rate limiting (`15 attempts / 15 min`).
  - Optional Cloudflare Turnstile CAPTCHA verification when `TURNSTILE_SECRET_KEY` is configured (explicitly disabled if unconfigured, never mocked).

## 3. Dual Control & Break-Glass Policy
- Destructive operations (`DELETE_ACCOUNT`, `WIPE_DEVICE`, `ROTATE_SHARED_SECRET`) require **two distinct authorized Admins/Approvers** (`approver1 !== approver2`).
- **Break-Glass Emergency Mode** is **disabled by default** (`breakGlassEnabled=false`). When explicitly enabled by tenant policy, emergency overrides require a mandatory justification and log a high-severity audit record.

## 4. Tamper-Evident Audit Ledger & Legal Hold
- Every state change appends to `audit_logs` under a per-tenant sequence lock (`sequenceNum`, `prevHash`, `payloadHash` SHA-256 over canonical JSON, and `hmacSignature` HMAC-SHA256).
- Any tampering, row deletion, or hash break is detected by `GET /api/v1/audit/verify` or `exitseal audit verify`.
- **Legal Hold vs. GDPR Erasure**: Active Legal Holds lock account deletion steps (`blocked_legal_hold`) and strictly block `POST /api/v1/employees/:id/gdpr-purge` until formally released.
