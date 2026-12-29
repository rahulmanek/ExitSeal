import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import {
  buildOtpAuthUri,
  consumeBackupCode,
  createDefaultKmsProvider,
  decryptTenantPayload,
  encryptTenantPayload,
  generateApiKey,
  generateBackupCodes,
  generateSessionToken,
  generateTotpSecret,
  hashPassword,
  hashToken,
  isIpAllowed,
  renderOtpAuthQrDataUrl,
  verifyPassword,
  verifyTotpCode,
} from "@exitseal/crypto";
import { appendAuditLog } from "./audit-writer";
import type { OffboardDb } from "./client";
import { hasPermission, type Permission } from "./rbac";
import {
  adminUsers,
  apiKeys,
  sessions,
  tenants,
  type AdminRole,
} from "./schema";
import { unwrapTenantDek } from "./tenant-crypto";

export interface AuthenticatedContext {
  authMethod: "session" | "api_key";
  actorId: string;
  actorEmail: string;
  actorName: string;
  role: AdminRole;
  homeTenantId: string;
  activeTenantId: string;
  mfaCompleted: boolean;
  mfaEnrolled: boolean;
  requireMfaEnrollment: boolean;
  sessionId?: string;
  scopes?: string[];
  ipAddress: string;
}

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function loginWithPassword(
  db: OffboardDb,
  params: {
    email: string;
    password: string;
    tenantSlug?: string;
    ipAddress: string;
    userAgent: string;
  }
): Promise<{
  rawSessionToken: string;
  requiresMfaChallenge: boolean;
  requiresMfaEnrollment: boolean;
  user: {
    id: string;
    email: string;
    name: string;
    role: AdminRole;
    tenantId: string;
    tenantName: string;
  };
}> {
  const normalizedEmail = params.email.trim().toLowerCase();

  let targetUser: typeof adminUsers.$inferSelect | undefined;
  let targetTenant: typeof tenants.$inferSelect | undefined;

  if (params.tenantSlug) {
    const [t] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, params.tenantSlug.trim().toLowerCase()))
      .limit(1);
    if (!t) {
      throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid credentials");
    }
    const [u] = await db
      .select()
      .from(adminUsers)
      .where(
        and(
          eq(adminUsers.tenantId, t.id),
          eq(adminUsers.email, normalizedEmail)
        )
      )
      .limit(1);
    targetTenant = t;
    targetUser = u;
  } else {
    const matches = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, normalizedEmail));
    if (matches.length > 1) {
      throw new AuthError(
        400,
        "TENANT_SLUG_REQUIRED",
        "Email belongs to multiple workspaces; provide workspace slug"
      );
    }
    if (matches[0]) {
      targetUser = matches[0];
      const [t] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, targetUser.tenantId))
        .limit(1);
      targetTenant = t;
    }
  }

  if (!targetUser || !targetTenant || targetUser.status !== "active") {
    throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid credentials");
  }

  if (!isIpAllowed(params.ipAddress, targetTenant.ipAllowlist)) {
    await appendAuditLog(db, {
      tenantId: targetTenant.id,
      actorType: "admin_user",
      actorId: targetUser.id,
      actorLabel: targetUser.email,
      action: "auth.login.blocked_ip",
      objectType: "admin_user",
      objectId: targetUser.id,
      ipAddress: params.ipAddress,
      metadata: { reason: "IP not in tenant allowlist" },
    });
    throw new AuthError(
      403,
      "IP_NOT_ALLOWED",
      "Access denied from this IP address by tenant policy"
    );
  }

  const validPw = await verifyPassword(params.password, targetUser.passwordHash);
  if (!validPw) {
    await appendAuditLog(db, {
      tenantId: targetTenant.id,
      actorType: "admin_user",
      actorId: targetUser.id,
      actorLabel: targetUser.email,
      action: "auth.login.failed",
      objectType: "admin_user",
      objectId: targetUser.id,
      ipAddress: params.ipAddress,
      metadata: { reason: "bad_password" },
    });
    throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid credentials");
  }

  const { rawToken, tokenHash } = generateSessionToken();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  const mfaCompleted = !targetUser.mfaEnabled;

  await db.insert(sessions).values({
    adminUserId: targetUser.id,
    tenantId: targetTenant.id,
    activeTenantId: targetTenant.id,
    tokenHash,
    mfaCompleted,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
    expiresAt,
  });

  await db
    .update(adminUsers)
    .set({ lastLoginAt: new Date(), updatedAt: new Date() })
    .where(eq(adminUsers.id, targetUser.id));

  await appendAuditLog(db, {
    tenantId: targetTenant.id,
    actorType: "admin_user",
    actorId: targetUser.id,
    actorLabel: targetUser.email,
    action: targetUser.mfaEnabled ? "auth.login.mfa_pending" : "auth.login.succeeded",
    objectType: "admin_user",
    objectId: targetUser.id,
    ipAddress: params.ipAddress,
    metadata: { role: targetUser.role, mfaEnabled: targetUser.mfaEnabled },
  });

  const isPrivilegedRole =
    targetUser.role === "OWNER" || targetUser.role === "ADMIN";
  const requiresMfaEnrollment =
    targetTenant.requireAdminMfa && isPrivilegedRole && !targetUser.mfaEnabled;

  return {
    rawSessionToken: rawToken,
    requiresMfaChallenge: targetUser.mfaEnabled,
    requiresMfaEnrollment,
    user: {
      id: targetUser.id,
      email: targetUser.email,
      name: targetUser.name,
      role: targetUser.role,
      tenantId: targetTenant.id,
      tenantName: targetTenant.name,
    },
  };
}

export async function beginTotpEnrollment(
  db: OffboardDb,
  ctx: AuthenticatedContext
): Promise<{
  secret: string;
  otpAuthUri: string;
  qrDataUrl: string;
}> {
  const [user] = await db
    .select()
    .from(adminUsers)
    .where(
      and(
        eq(adminUsers.id, ctx.actorId),
        eq(adminUsers.tenantId, ctx.homeTenantId)
      )
    )
    .limit(1);

  if (!user) {
    throw new AuthError(404, "USER_NOT_FOUND", "Admin user not found");
  }

  const secret = generateTotpSecret();
  const { dek, keyVersion } = await unwrapTenantDek(db, ctx.homeTenantId);
  const encrypted = encryptTenantPayload(
    dek,
    ctx.homeTenantId,
    "admin-totp-secret",
    secret,
    keyVersion
  );

  await db
    .update(adminUsers)
    .set({
      totpSecretEncrypted: encrypted,
      totpLastAcceptedStep: null,
      updatedAt: new Date(),
    })
    .where(eq(adminUsers.id, user.id));

  const otpAuthUri = buildOtpAuthUri({
    secret,
    accountName: user.email,
    issuer: "ExitSeal",
  });
  const qrDataUrl = await renderOtpAuthQrDataUrl(otpAuthUri);

  return { secret, otpAuthUri, qrDataUrl };
}

export async function confirmTotpEnrollment(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  totpCode: string
): Promise<{ backupCodes: string[] }> {
  const [user] = await db
    .select()
    .from(adminUsers)
    .where(
      and(
        eq(adminUsers.id, ctx.actorId),
        eq(adminUsers.tenantId, ctx.homeTenantId)
      )
    )
    .limit(1);

  if (!user || !user.totpSecretEncrypted) {
    throw new AuthError(400, "MFA_NOT_INITIALIZED", "Start MFA enrollment first");
  }

  const { dek } = await unwrapTenantDek(db, ctx.homeTenantId);
  const secret = decryptTenantPayload(
    dek,
    ctx.homeTenantId,
    "admin-totp-secret",
    user.totpSecretEncrypted
  );

  const verified = verifyTotpCode(secret, totpCode, {
    lastAcceptedStep: user.totpLastAcceptedStep,
  });
  if (!verified.valid || verified.matchedStep === null) {
    throw new AuthError(401, "INVALID_TOTP", "Invalid authenticator code");
  }

  const { plaintextCodes, hashedCodes } = generateBackupCodes(8);

  await db
    .update(adminUsers)
    .set({
      mfaEnabled: true,
      totpLastAcceptedStep: verified.matchedStep,
      mfaVerifiedAt: new Date(),
      backupCodesHashes: hashedCodes,
      updatedAt: new Date(),
    })
    .where(eq(adminUsers.id, user.id));

  if (ctx.sessionId) {
    await db
      .update(sessions)
      .set({ mfaCompleted: true })
      .where(eq(sessions.id, ctx.sessionId));
  }

  await appendAuditLog(db, {
    tenantId: ctx.homeTenantId,
    actorType: "admin_user",
    actorId: user.id,
    actorLabel: user.email,
    action: "auth.mfa.enrolled",
    objectType: "admin_user",
    objectId: user.id,
    ipAddress: ctx.ipAddress,
    metadata: { backupCodesGenerated: plaintextCodes.length },
  });

  return { backupCodes: plaintextCodes };
}

export async function verifySessionMfaChallenge(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  code: string
): Promise<{ method: "totp" | "backup_code" }> {
  if (!ctx.sessionId) {
    throw new AuthError(400, "SESSION_REQUIRED", "Session required for MFA challenge");
  }
  const [user] = await db
    .select()
    .from(adminUsers)
    .where(
      and(
        eq(adminUsers.id, ctx.actorId),
        eq(adminUsers.tenantId, ctx.homeTenantId)
      )
    )
    .limit(1);

  if (!user || !user.mfaEnabled || !user.totpSecretEncrypted) {
    throw new AuthError(400, "MFA_NOT_ENABLED", "MFA is not enabled on this account");
  }

  const { dek } = await unwrapTenantDek(db, ctx.homeTenantId);
  const secret = decryptTenantPayload(
    dek,
    ctx.homeTenantId,
    "admin-totp-secret",
    user.totpSecretEncrypted
  );

  const totpCheck = verifyTotpCode(secret, code, {
    lastAcceptedStep: user.totpLastAcceptedStep,
  });

  if (totpCheck.valid && totpCheck.matchedStep !== null) {
    await db
      .update(adminUsers)
      .set({
        totpLastAcceptedStep: totpCheck.matchedStep,
        mfaVerifiedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(adminUsers.id, user.id));

    await db
      .update(sessions)
      .set({ mfaCompleted: true })
      .where(eq(sessions.id, ctx.sessionId));

    await appendAuditLog(db, {
      tenantId: ctx.homeTenantId,
      actorType: "admin_user",
      actorId: user.id,
      actorLabel: user.email,
      action: "auth.mfa.verified",
      objectType: "session",
      objectId: ctx.sessionId,
      ipAddress: ctx.ipAddress,
      metadata: { method: "totp" },
    });

    return { method: "totp" };
  }

  const backupCheck = consumeBackupCode(code, user.backupCodesHashes);
  if (backupCheck.valid) {
    await db
      .update(adminUsers)
      .set({
        backupCodesHashes: backupCheck.remainingHashes,
        mfaVerifiedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(adminUsers.id, user.id));

    await db
      .update(sessions)
      .set({ mfaCompleted: true })
      .where(eq(sessions.id, ctx.sessionId));

    await appendAuditLog(db, {
      tenantId: ctx.homeTenantId,
      actorType: "admin_user",
      actorId: user.id,
      actorLabel: user.email,
      action: "auth.mfa.backup_code_consumed",
      objectType: "session",
      objectId: ctx.sessionId,
      ipAddress: ctx.ipAddress,
      metadata: { remainingBackupCodes: backupCheck.remainingHashes.length },
    });

    return { method: "backup_code" };
  }

  await appendAuditLog(db, {
    tenantId: ctx.homeTenantId,
    actorType: "admin_user",
    actorId: user.id,
    actorLabel: user.email,
    action: "auth.mfa.failed",
    objectType: "session",
    objectId: ctx.sessionId,
    ipAddress: paramsIp(ctx.ipAddress),
    metadata: {},
  });

  throw new AuthError(401, "INVALID_MFA_CODE", "Invalid TOTP or backup recovery code");
}

function paramsIp(ip: string): string {
  return ip || "127.0.0.1";
}

export async function authenticateSessionToken(
  db: OffboardDb,
  rawToken: string,
  ipAddress: string
): Promise<AuthenticatedContext> {
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const [session] = await db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now)
      )
    )
    .limit(1);

  if (!session) {
    throw new AuthError(401, "UNAUTHORIZED", "Invalid or expired session");
  }

  const [user] = await db
    .select()
    .from(adminUsers)
    .where(eq(adminUsers.id, session.adminUserId))
    .limit(1);

  const [activeTenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.activeTenantId))
    .limit(1);

  if (!user || user.status !== "active" || !activeTenant) {
    throw new AuthError(401, "UNAUTHORIZED", "Session user or tenant inactive");
  }

  if (!isIpAllowed(ipAddress, activeTenant.ipAllowlist)) {
    throw new AuthError(403, "IP_NOT_ALLOWED", "Client IP blocked by tenant policy");
  }

  const isPrivilegedRole = user.role === "OWNER" || user.role === "ADMIN";
  const requireMfaEnrollment =
    activeTenant.requireAdminMfa && isPrivilegedRole && !user.mfaEnabled;

  return {
    authMethod: "session",
    actorId: user.id,
    actorEmail: user.email,
    actorName: user.name,
    role: user.role,
    homeTenantId: user.tenantId,
    activeTenantId: activeTenant.id,
    mfaCompleted: session.mfaCompleted,
    mfaEnrolled: user.mfaEnabled,
    requireMfaEnrollment,
    sessionId: session.id,
    ipAddress,
  };
}

export async function authenticateApiKey(
  db: OffboardDb,
  rawKey: string,
  ipAddress: string
): Promise<AuthenticatedContext> {
  const keyHash = hashToken(rawKey);
  const [record] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);

  if (!record || (record.expiresAt && record.expiresAt < new Date())) {
    throw new AuthError(401, "INVALID_API_KEY", "Invalid or expired API key");
  }

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, record.tenantId))
    .limit(1);

  if (!tenant) {
    throw new AuthError(401, "INVALID_API_KEY", "Tenant not found");
  }

  if (!isIpAllowed(ipAddress, tenant.ipAllowlist)) {
    throw new AuthError(403, "IP_NOT_ALLOWED", "Client IP blocked by tenant policy");
  }

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, record.id));

  return {
    authMethod: "api_key",
    actorId: record.id,
    actorEmail: `apikey:${record.keyPrefix}`,
    actorName: record.name,
    role: record.role,
    homeTenantId: tenant.id,
    activeTenantId: tenant.id,
    mfaCompleted: true,
    mfaEnrolled: true,
    requireMfaEnrollment: false,
    scopes: record.scopes,
    ipAddress,
  };
}

/**
 * Verifies session/API-key authentication, MFA completion, and RBAC permission.
 * Enforces mandatory MFA challenge and Admin MFA enrollment gate.
 */
export function authorizeAction(
  ctx: AuthenticatedContext,
  permission: Permission,
  options?: { allowPreMfaEnrollment?: boolean }
): void {
  if (!ctx.mfaCompleted) {
    throw new AuthError(
      403,
      "MFA_CHALLENGE_REQUIRED",
      "Complete two-factor verification before accessing tenant resources"
    );
  }
  if (ctx.requireMfaEnrollment && !options?.allowPreMfaEnrollment) {
    throw new AuthError(
      403,
      "MFA_ENROLLMENT_REQUIRED",
      "Tenant policy requires Admins/Owners to enroll TOTP MFA before performing operations"
    );
  }
  if (!hasPermission(ctx.role, permission)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      `Role ${ctx.role} lacks required permission: ${permission}`
    );
  }
}

export async function switchWorkspaceTenant(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  targetTenantId: string
): Promise<{ activeTenantId: string; activeTenantName: string }> {
  authorizeAction(ctx, "tenant:switch");
  if (!ctx.sessionId) {
    throw new AuthError(400, "SESSION_REQUIRED", "Only interactive sessions can switch workspaces");
  }

  const [user] = await db
    .select()
    .from(adminUsers)
    .where(eq(adminUsers.id, ctx.actorId))
    .limit(1);
  const [targetTenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, targetTenantId))
    .limit(1);

  if (!user || !targetTenant) {
    throw new AuthError(404, "TENANT_NOT_FOUND", "Target workspace not found");
  }

  const permitted =
    targetTenant.id === user.tenantId ||
    targetTenant.parentTenantId === user.tenantId ||
    user.mspTenantAccess.includes(targetTenant.id);

  if (!permitted) {
    throw new AuthError(
      403,
      "CROSS_TENANT_FORBIDDEN",
      "User does not have MSP/subsidiary access to this tenant"
    );
  }

  await db
    .update(sessions)
    .set({ activeTenantId: targetTenant.id })
    .where(eq(sessions.id, ctx.sessionId));

  await appendAuditLog(db, {
    tenantId: targetTenant.id,
    actorType: "admin_user",
    actorId: user.id,
    actorLabel: user.email,
    action: "tenant.msp_workspace_switched",
    objectType: "tenant",
    objectId: targetTenant.id,
    ipAddress: ctx.ipAddress,
    metadata: { originTenantId: user.tenantId },
  });

  return { activeTenantId: targetTenant.id, activeTenantName: targetTenant.name };
}

export async function createTenantApiKey(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: { name: string; role: AdminRole; scopes: string[]; expiresInDays?: number }
): Promise<{ id: string; rawKey: string; keyPrefix: string }> {
  authorizeAction(ctx, "api_keys:manage");
  const { rawKey, keyPrefix, keyHash } = generateApiKey();
  const expiresAt = params.expiresInDays
    ? new Date(Date.now() + params.expiresInDays * 86_400_000)
    : null;

  const [created] = await db
    .insert(apiKeys)
    .values({
      tenantId: ctx.activeTenantId,
      createdById: ctx.actorId,
      name: params.name,
      keyPrefix,
      keyHash,
      role: params.role,
      scopes: params.scopes,
      expiresAt,
    })
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: "api_key.created",
    objectType: "api_key",
    objectId: created!.id,
    ipAddress: ctx.ipAddress,
    metadata: { keyPrefix, role: params.role, scopes: params.scopes },
  });

  return { id: created!.id, rawKey, keyPrefix };
}

export async function createTenantAdminUser(
  db: OffboardDb,
  params: {
    tenantId: string;
    email: string;
    name: string;
    password: string;
    role: AdminRole;
    mspTenantAccess?: string[];
  }
) {
  const passwordHash = await hashPassword(params.password);
  const [created] = await db
    .insert(adminUsers)
    .values({
      tenantId: params.tenantId,
      email: params.email.trim().toLowerCase(),
      name: params.name,
      passwordHash,
      role: params.role,
      mspTenantAccess: params.mspTenantAccess ?? [],
    })
    .returning();
  return created!;
}

export async function provisionTenant(
  db: OffboardDb,
  params: {
    slug: string;
    name: string;
    dataRegion?: "us-east" | "eu-central" | "ap-southeast" | "on-prem";
    plan?: "trial" | "basic" | "pro" | "enterprise";
    parentTenantId?: string | null;
    requireAdminMfa?: boolean;
  }
) {
  const tenantId = crypto.randomUUID();
  const kms = createDefaultKmsProvider();
  const { wrappedDek, keyVersion } = await (
    await import("@exitseal/crypto")
  ).generateWrappedTenantDek(tenantId, kms);

  const [created] = await db
    .insert(tenants)
    .values({
      id: tenantId,
      slug: params.slug.trim().toLowerCase(),
      name: params.name,
      parentTenantId: params.parentTenantId ?? null,
      dataRegion: params.dataRegion ?? "us-east",
      plan: params.plan ?? "pro",
      requireAdminMfa: params.requireAdminMfa ?? true,
      dekEncrypted: wrappedDek,
      dekKeyVersion: keyVersion,
    })
    .returning();

  return created!;
}
