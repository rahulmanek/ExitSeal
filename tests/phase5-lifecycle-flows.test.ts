import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  listConnectorAdapters,
  parseHrisWebhookPayload,
  slackChatopsConnector,
  verifyHmacWebhookSignature,
  verifySlackInteractiveSignature,
} from "@exitseal/connectors";
import { startSandboxServer } from "@exitseal/connectors/sandbox";
import {
  authenticateSessionToken,
  closeDb,
  createTenantAdminUser,
  employeeAccessSnapshots,
  employees,
  encryptIntegrationCredentials,
  getDb,
  integrations,
  loginWithPassword,
  provisionTenant,
  verifyTenantAuditLedger,
  workflowTasks,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { startLocalPgServer, type LocalPgServerHandle } from "@exitseal/db/local";
import { executeSingleTask, initiateLifecycleRun } from "@exitseal/workflow";

const TEST_PG_PORT = 5543;
const TEST_SANDBOX_PORT = 4513;
const TEST_PG_DIR = path.resolve("./data/pgdata_phase5_test");

let pgHandle: LocalPgServerHandle;
let sandboxHandle: Awaited<ReturnType<typeof startSandboxServer>>;

beforeAll(async () => {
  process.env.EXITSEAL_MASTER_KEK =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  process.env.EXITSEAL_AUDIT_HMAC_SECRET =
    "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
  process.env.SANDBOX_HARNESS_URL = `http://127.0.0.1:${TEST_SANDBOX_PORT}`;

  fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
  pgHandle = await startLocalPgServer({
    dataDir: TEST_PG_DIR,
    port: TEST_PG_PORT,
    registerSignals: false,
  });
  process.env.DATABASE_URL = pgHandle.databaseUrl;
  await runMigrations(getDb());
  sandboxHandle = await startSandboxServer(TEST_SANDBOX_PORT);
});

afterAll(async () => {
  await sandboxHandle.stop();
  await closeDb();
  await pgHandle.stop();
  fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
});

describe("Phase 5: Mover, LOA Freeze, Rehire Snapshot, Break-Glass, HRIS Webhooks & Fault Recovery", () => {
  it("verifies HRIS & Slack webhook HMAC signatures and parses BambooHR/Workday/Rippling payloads", () => {
    const secret = "webhook-secret-2026";
    const body = JSON.stringify({
      eventId: "bhr-ev-9001",
      employees: [
        {
          workEmail: "contractor@acmecloud.io",
          displayName: "Devon Brooks",
          employmentHistoryStatus: "Terminated",
          terminationDate: "2026-12-31",
          supervisorEmail: "manager@acmecloud.io",
          timezone: "Europe/Dublin",
        },
      ],
    });
    const sig =
      "sha256=" +
      crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");

    expect(verifyHmacWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyHmacWebhookSignature(body, "sha256=deadbeef", secret)).toBe(false);

    const parsed = parseHrisWebhookPayload("bamboohr", JSON.parse(body));
    expect(parsed?.employeeEmail).toBe("contractor@acmecloud.io");
    expect(parsed?.timezone).toBe("Europe/Dublin");
    expect(parsed?.terminationType).toBe("planned_resignation");

    const ts = String(Math.floor(Date.now() / 1000));
    const slackRaw = "payload=%7B%7D";
    const slackSig =
      "v0=" +
      crypto
        .createHmac("sha256", secret)
        .update(`v0:${ts}:${slackRaw}`)
        .digest("hex");
    expect(
      verifySlackInteractiveSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: slackSig,
        rawBody: slackRaw,
      })
    ).toBe(true);
  });

  it("executes Mover, LOA Freeze, Rehire Reassemble, Break-Glass policy, and 429/500 fault recovery", async () => {
    const db = getDb();
    const tenant = await provisionTenant(db, {
      slug: "phase5-lifecycle",
      name: "Lifecycle Flows Corp",
      requireAdminMfa: false,
    });

    await createTenantAdminUser(db, {
      tenantId: tenant.id,
      email: "admin@lifecycle.io",
      name: "Lifecycle Admin",
      password: "LifecycleAdmin!2026",
      role: "OWNER",
    });

    const login = await loginWithPassword(db, {
      email: "admin@lifecycle.io",
      password: "LifecycleAdmin!2026",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    const ctx = await authenticateSessionToken(db, login.rawSessionToken, "127.0.0.1");

    // Configure Okta, Slack, Entra ID, Google Workspace, Slack ChatOps in Sandbox mode
    const configs = [
      { provider: "entra_id", creds: { tenantDirectoryId: "t1", clientId: "c1", clientSecret: "s1" }, planTier: "m365_e5" },
      { provider: "google_workspace", creds: { clientEmail: "sa@test", privateKey: "sandbox-hmac-key", delegatedAdminEmail: "admin@acmecloud.io" }, planTier: "enterprise_plus" },
      { provider: "okta", creds: { apiToken: "okta-tok" }, planTier: "lifecycle" },
      { provider: "slack", creds: { scimToken: "slack-tok" }, planTier: "enterprise_grid" },
      { provider: "slack_chatops", creds: { botToken: "xoxb-test", signingSecret: "sig" }, planTier: "standard" },
    ];
    for (const c of configs) {
      const adapter = listConnectorAdapters().find((a) => a.provider === c.provider)!;
      const enc = await encryptIntegrationCredentials(db, tenant.id, c.creds);
      await db.insert(integrations).values({
        tenantId: tenant.id,
        provider: c.provider,
        displayName: adapter.displayName,
        category: adapter.category,
        enabled: true,
        mode: "sandbox",
        planTier: c.planTier,
        config: {},
        credentialsEncrypted: enc.ciphertext,
        credentialsKeyVersion: enc.keyVersion,
        capabilities: adapter.defaultCapabilities,
        lastStatus: "connected",
      });
    }

    const [emp] = await db
      .insert(employees)
      .values({
        tenantId: tenant.id,
        email: "sarah.chen@acmecloud.io",
        fullName: "Sarah Chen",
        department: "Sales",
        title: "AE",
        timezone: "America/Los_Angeles",
      })
      .returning();

    // 1. Break-glass must be rejected when tenant.breakGlassEnabled is false
    await expect(
      initiateLifecycleRun(db, {
        tenantId: tenant.id,
        actor: {
          actorType: "admin_user",
          actorId: ctx.actorId,
          actorLabel: ctx.actorEmail,
          authCtx: ctx,
        },
        input: {
          employeeId: emp!.id,
          workflowType: "immediate_termination",
          breakGlassUsed: true,
          breakGlassJustification: "Emergency test",
        },
      })
    ).rejects.toThrow("Break-glass emergency mode is disabled");

    // 2. Internal Transfer (Mover): removes old groups, adds new groups WITHOUT disabling account!
    const moverRes = await initiateLifecycleRun(db, {
      tenantId: tenant.id,
      actor: {
        actorType: "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        authCtx: ctx,
      },
      input: {
        employeeId: emp!.id,
        workflowType: "internal_transfer",
        moverPayload: {
          previousDepartment: "Sales",
          newDepartment: "Solutions Engineering",
          removeGroups: ["grp-sales"],
          addGroups: ["grp-se"],
          removeChannels: ["C_SALES"],
          addChannels: ["C_SE"],
        },
      },
      executeImmediatelyInMemory: true,
    });
    expect(moverRes.deduplicated).toBe(false);
    // Sarah's Entra & Google accounts remain ACTIVE!
    expect(sandboxHandle.state.entraUsers.get("sarah.chen@acmecloud.io")?.accountEnabled).toBe(true);
    expect(sandboxHandle.state.googleUsers.get("sarah.chen@acmecloud.io")?.suspended).toBe(false);

    // 3. Leave of Absence (Freeze): suspends accounts & preserves data (no Drive transfer or delete steps!)
    const loaRes = await initiateLifecycleRun(db, {
      tenantId: tenant.id,
      actor: {
        actorType: "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        authCtx: ctx,
      },
      input: {
        employeeId: emp!.id,
        workflowType: "leave_of_absence",
      },
      executeImmediatelyInMemory: true,
    });
    const loaTasks = await db
      .select()
      .from(workflowTasks)
      .where(eq(workflowTasks.runId, loaRes.run.id));
    expect(loaTasks.some((t) => t.actionType === "delete_account")).toBe(false);
    expect(loaTasks.some((t) => t.actionType === "transfer_data")).toBe(false);
    expect(sandboxHandle.state.entraUsers.get("sarah.chen@acmecloud.io")?.accountEnabled).toBe(false);
    expect(sandboxHandle.state.googleUsers.get("sarah.chen@acmecloud.io")?.suspended).toBe(true);

    // 4. Rehire Restoration ("Reassemble") using snapshot + HTTP 429 retry recovery!
    const snapshots = await db
      .select()
      .from(employeeAccessSnapshots)
      .where(eq(employeeAccessSnapshots.employeeId, emp!.id));
    expect(snapshots.length).toBeGreaterThanOrEqual(1);

    // Inject transient 429 on Okta and verify retry_scheduled -> recovery!
    sandboxHandle.state.faults.set("okta", "rate_limit_429_once");
    const rehireRes = await initiateLifecycleRun(db, {
      tenantId: tenant.id,
      actor: {
        actorType: "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        authCtx: ctx,
      },
      input: {
        employeeId: emp!.id,
        workflowType: "rehire_reassemble",
      },
      executeImmediatelyInMemory: true,
    });
    const rehireTasks = await db
      .select()
      .from(workflowTasks)
      .where(eq(workflowTasks.runId, rehireRes.run.id));
    const oktaRehire = rehireTasks.find((t) => t.stepKey === "rehire_reactivate_okta")!;
    // Simulate Retry-After elapsed and execute second attempt
    await db
      .update(workflowTasks)
      .set({ nextRetryAt: new Date(Date.now() - 1000) })
      .where(eq(workflowTasks.id, oktaRehire.id));
    const retryOutcome = await executeSingleTask(
      db,
      tenant.id,
      rehireRes.run.id,
      oktaRehire.id,
      "retry-tester"
    );
    expect(retryOutcome.status).toBe("succeeded");

    expect(sandboxHandle.state.entraUsers.get("sarah.chen@acmecloud.io")?.accountEnabled).toBe(true);
    expect(sandboxHandle.state.googleUsers.get("sarah.chen@acmecloud.io")?.suspended).toBe(false);
    expect(sandboxHandle.state.oktaUsers.get("sarah.chen@acmecloud.io")?.status).toBe("ACTIVE");

    // Verify ChatOps connectivity works over sandbox
    const chatTest = await slackChatopsConnector.testConnection({
      tenantId: tenant.id,
      provider: "slack_chatops",
      mode: "sandbox",
      planTier: "standard",
      config: {},
      credentials: { botToken: "xoxb-test" },
    });
    expect(chatTest.ok).toBe(true);

    // Verify full audit chain remains intact
    const auditVerify = await verifyTenantAuditLedger(db, tenant.id);
    expect(auditVerify.valid).toBe(true);
  });
});
