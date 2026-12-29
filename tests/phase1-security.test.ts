import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  computeTotpCode,
  decryptTenantPayload,
  encryptTenantPayload,
  EnvKmsProvider,
  generateBackupCodes,
  generateTotpSecret,
  generateWrappedTenantDek,
  hashPassword,
  isIpAllowed,
  verifyPassword,
  verifyTotpCode,
  consumeBackupCode,
} from "@exitseal/crypto";
import {
  appendAuditLog,
  authenticateApiKey,
  authenticateSessionToken,
  authorizeAction,
  beginTotpEnrollment,
  closeDb,
  confirmTotpEnrollment,
  createTenantAdminUser,
  createTenantApiKey,
  decryptIntegrationCredentials,
  encryptIntegrationCredentials,
  getDb,
  loginWithPassword,
  provisionTenant,
  rotateTenantEncryptionKey,
  switchWorkspaceTenant,
  verifySessionMfaChallenge,
  verifyTenantAuditLedger,
  auditLogs,
  integrations,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { startLocalPgServer, type LocalPgServerHandle } from "@exitseal/db/local";

const TEST_PORT = 5541;
const TEST_PG_DIR = path.resolve("./data/pgdata_phase1_test");

let pgHandle: LocalPgServerHandle;

beforeAll(async () => {
  process.env.EXITSEAL_MASTER_KEK =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  process.env.EXITSEAL_AUDIT_HMAC_SECRET =
    "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

  fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
  pgHandle = await startLocalPgServer({
    dataDir: TEST_PG_DIR,
    port: TEST_PORT,
    registerSignals: false,
  });
  process.env.DATABASE_URL = pgHandle.databaseUrl;
  await runMigrations(getDb());
});

afterAll(async () => {
  await closeDb();
  await pgHandle.stop();
  fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
});

describe("Phase 1: Cryptography, Auth, MFA, RBAC & Tamper-Evident Audit Ledger", () => {
  it("enforces tenant-bound AES-256-GCM AAD so cross-tenant decryption fails", async () => {
    const kms = new EnvKmsProvider(process.env.EXITSEAL_MASTER_KEK!);
    const tenantA = crypto.randomUUID();
    const tenantB = crypto.randomUUID();
    const { dek: dekA } = await generateWrappedTenantDek(tenantA, kms);
    const { dek: dekB } = await generateWrappedTenantDek(tenantB, kms);

    const secretCipher = encryptTenantPayload(
      dekA,
      tenantA,
      "integration-credentials",
      JSON.stringify({ token: "xoxb-secret-token" })
    );

    expect(
      decryptTenantPayload(dekA, tenantA, "integration-credentials", secretCipher)
    ).toBe('{"token":"xoxb-secret-token"}');

    // Cross-tenant decryption with Tenant B's DEK or AAD must fail GCM tag verification
    expect(() =>
      decryptTenantPayload(dekA, tenantB, "integration-credentials", secretCipher)
    ).toThrow();
    expect(() =>
      decryptTenantPayload(dekB, tenantB, "integration-credentials", secretCipher)
    ).toThrow();
  });

  it("verifies passwords, CIDR IPv4/IPv6 allowlists, TOTP MFA replay protection, and single-use backup codes", async () => {
    const pwHash = await hashPassword("Sup3rS3cur3!Pass");
    expect(await verifyPassword("Sup3rS3cur3!Pass", pwHash)).toBe(true);
    expect(await verifyPassword("WrongPassword123", pwHash)).toBe(false);

    expect(isIpAllowed("10.24.5.19", ["10.24.0.0/16"])).toBe(true);
    expect(isIpAllowed("::ffff:10.24.5.19", ["10.24.0.0/16"])).toBe(true);
    expect(isIpAllowed("192.168.1.5", ["10.24.0.0/16"])).toBe(false);
    expect(isIpAllowed("2001:db8:1::42", ["2001:db8:1::/48"])).toBe(true);

    const secret = generateTotpSecret();
    const fixedNow = 1_798_572_000_000;
    const step = Math.floor(fixedNow / 1000 / 30);
    const code = computeTotpCode(secret, step);

    const first = verifyTotpCode(secret, code, { nowMs: fixedNow });
    expect(first.valid).toBe(true);
    expect(first.matchedStep).toBe(step);

    // Replay with the same step must be rejected
    const replay = verifyTotpCode(secret, code, {
      nowMs: fixedNow,
      lastAcceptedStep: first.matchedStep,
    });
    expect(replay.valid).toBe(false);

    const { plaintextCodes, hashedCodes } = generateBackupCodes(4);
    const consume1 = consumeBackupCode(plaintextCodes[0]!, hashedCodes);
    expect(consume1.valid).toBe(true);
    expect(consume1.remainingHashes).toHaveLength(3);

    // Same backup code cannot be reused
    const consumeAgain = consumeBackupCode(
      plaintextCodes[0]!,
      consume1.remainingHashes
    );
    expect(consumeAgain.valid).toBe(false);
  });

  it("enforces mandatory Admin MFA enrollment/challenge, RBAC, MSP tenant switch, and DEK key rotation", async () => {
    const db = getDb();
    const parentTenant = await provisionTenant(db, {
      slug: "phase1-parent",
      name: "Parent Corp",
      requireAdminMfa: true,
    });
    const childTenant = await provisionTenant(db, {
      slug: "phase1-child",
      name: "Child Sub Corp",
      parentTenantId: parentTenant.id,
      requireAdminMfa: true,
    });
    const unrelatedTenant = await provisionTenant(db, {
      slug: "phase1-unrelated",
      name: "Unrelated Rival Corp",
      requireAdminMfa: true,
    });

    await createTenantAdminUser(db, {
      tenantId: parentTenant.id,
      email: "owner@parent.io",
      name: "Parent Owner",
      password: "OwnerStrongPassword!99",
      role: "OWNER",
      mspTenantAccess: [childTenant.id],
    });

    await createTenantAdminUser(db, {
      tenantId: parentTenant.id,
      email: "auditor@parent.io",
      name: "External Auditor",
      password: "AuditorStrongPassword!99",
      role: "AUDITOR",
    });

    // Owner login before MFA enrollment -> requiresMfaEnrollment=true
    const login1 = await loginWithPassword(db, {
      email: "owner@parent.io",
      password: "OwnerStrongPassword!99",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    expect(login1.requiresMfaEnrollment).toBe(true);

    const preMfaCtx = await authenticateSessionToken(
      db,
      login1.rawSessionToken,
      "127.0.0.1"
    );
    // Blocked from running operations until TOTP is enrolled
    expect(() => authorizeAction(preMfaCtx, "runs:initiate")).toThrow();

    const enrollment = await beginTotpEnrollment(db, preMfaCtx);
    const step = Math.floor(Date.now() / 1000 / 30);
    const validTotp = computeTotpCode(enrollment.secret, step);
    const { backupCodes } = await confirmTotpEnrollment(db, preMfaCtx, validTotp);
    expect(backupCodes).toHaveLength(8);

    // Subsequent login enforces MFA challenge until verified
    const login2 = await loginWithPassword(db, {
      email: "owner@parent.io",
      password: "OwnerStrongPassword!99",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    expect(login2.requiresMfaChallenge).toBe(true);

    const pendingCtx = await authenticateSessionToken(
      db,
      login2.rawSessionToken,
      "127.0.0.1"
    );
    expect(() => authorizeAction(pendingCtx, "runs:read")).toThrow();

    // Verify using single-use backup code
    await verifySessionMfaChallenge(db, pendingCtx, backupCodes[0]!);
    const verifiedCtx = await authenticateSessionToken(
      db,
      login2.rawSessionToken,
      "127.0.0.1"
    );
    expect(() => authorizeAction(verifiedCtx, "integrations:write")).not.toThrow();

    // MSP workspace switching allowed to childTenant, forbidden to unrelatedTenant
    const switched = await switchWorkspaceTenant(db, verifiedCtx, childTenant.id);
    expect(switched.activeTenantId).toBe(childTenant.id);
    await expect(
      switchWorkspaceTenant(db, verifiedCtx, unrelatedTenant.id)
    ).rejects.toThrow();

    // Auditor RBAC enforcement
    const audLogin = await loginWithPassword(db, {
      email: "auditor@parent.io",
      password: "AuditorStrongPassword!99",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    const audCtx = await authenticateSessionToken(
      db,
      audLogin.rawSessionToken,
      "127.0.0.1"
    );
    expect(() => authorizeAction(audCtx, "audit:read")).not.toThrow();
    expect(() => authorizeAction(audCtx, "runs:initiate")).toThrow();

    // API key creation & authentication
    const keyRes = await createTenantApiKey(db, verifiedCtx, {
      name: "CI Automation",
      role: "OPERATOR",
      scopes: ["exitseal:write"],
    });
    const apiCtx = await authenticateApiKey(db, keyRes.rawKey, "127.0.0.1");
    expect(apiCtx.activeTenantId).toBe(parentTenant.id);
    expect(apiCtx.role).toBe("OPERATOR");

    // Store encrypted integration credential and perform live DEK rotation
    const encCred = await encryptIntegrationCredentials(db, parentTenant.id, {
      scimToken: "scim_live_secret_1234",
    });
    await db.insert(integrations).values({
      tenantId: parentTenant.id,
      provider: "slack",
      displayName: "Slack",
      category: "saas",
      enabled: true,
      mode: "live",
      planTier: "enterprise_grid",
      credentialsEncrypted: encCred.ciphertext,
      credentialsKeyVersion: encCred.keyVersion,
      capabilities: {
        supportsApiDeactivate: true,
        supportsSessionRevoke: true,
        supportsOAuthRevoke: true,
        supportsDataTransfer: false,
        supportsDeviceWipe: false,
      },
      lastStatus: "connected",
    });

    const rotation = await rotateTenantEncryptionKey(db, parentTenant.id);
    expect(rotation.newKeyVersion).toBe(2);
    expect(rotation.reencryptedIntegrations).toBe(1);
    expect(rotation.reencryptedTotp).toBe(1);

    const [reloadedInt] = await db
      .select()
      .from(integrations)
      .where(eq(integrations.tenantId, parentTenant.id))
      .limit(1);
    const decryptedAfterRotation = await decryptIntegrationCredentials<{
      scimToken: string;
    }>(db, parentTenant.id, reloadedInt!.credentialsEncrypted!);
    expect(decryptedAfterRotation.scimToken).toBe("scim_live_secret_1234");
  });

  it("maintains linear hash-chained HMAC audit ledger under concurrency and detects tampering", async () => {
    const db = getDb();
    const tenant = await provisionTenant(db, {
      slug: "phase1-audit",
      name: "Audit Ledger Test Corp",
    });

    // Write 10 concurrent audit log entries; advisory lock guarantees strict sequence continuity
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        appendAuditLog(db, {
          tenantId: tenant.id,
          actorType: "system_worker",
          actorId: `worker-${idx}`,
          actorLabel: "worker",
          action: "task.executed",
          objectType: "workflow_task",
          objectId: `task-${idx}`,
          metadata: { stepIndex: idx, ok: true },
        })
      )
    );

    const cleanCheck = await verifyTenantAuditLedger(db, tenant.id);
    expect(cleanCheck.valid).toBe(true);
    expect(cleanCheck.checkedCount).toBe(10);
    expect(cleanCheck.latestSequence).toBe(10);

    // Simulate adversarial DB tampering on row #5 (modifying metadata)
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, tenant.id));
    const seq5 = rows.find((r) => r.sequenceNum === 5)!;
    await db
      .update(auditLogs)
      .set({ metadata: { stepIndex: 4, ok: false, tampered: true } })
      .where(eq(auditLogs.id, seq5.id));

    const tamperedCheck = await verifyTenantAuditLedger(db, tenant.id);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.brokenAtSequence).toBe(5);
    expect(tamperedCheck.reason).toContain("tampering");
  });
});
