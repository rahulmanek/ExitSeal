import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  listConnectorAdapters,
  slackConnector,
  onepasswordConnector,
  intuneConnector,
} from "@exitseal/connectors";
import { startSandboxServer } from "@exitseal/connectors/sandbox";
import {
  authenticateSessionToken,
  closeDb,
  createTenantAdminUser,
  devices,
  discoveredAssets,
  employeeAccessSnapshots,
  employees,
  encryptIntegrationCredentials,
  getDb,
  integrations,
  loginWithPassword,
  offboardingRuns,
  provisionTenant,
  residualAccessChecks,
  verifyTenantAuditLedger,
  workflowTasks,
  approvalRequests,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { startLocalPgServer, type LocalPgServerHandle } from "@exitseal/db/local";
import {
  computeLocalCutoffUtc,
  executeDeviceCommand,
  executeGdprEmployeePurge,
  initiateLifecycleRun,
  placeLegalHold,
  releaseLegalHold,
  remediateManualTask,
  runShadowDiscoveryScan,
  startBullMqWorker,
  submitApprovalDecision,
} from "@exitseal/workflow";

const TEST_PG_PORT = 5542;
const TEST_SANDBOX_PORT = 4512;
const TEST_PG_DIR = path.resolve("./data/pgdata_phase2_4_test");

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

describe("Phase 2-4: Durable Workflows, Real-Protocol Sandbox Connectors, Discovery, MDM & Legal Hold", () => {
  it("computes accurate IANA timezone local cutoffs across NY and Dublin", () => {
    const ny = computeLocalCutoffUtc({
      dateIsoOrDate: "2026-06-15T00:00:00.000Z",
      cutoffLocalTime: "09:00",
      timezone: "America/New_York",
    });
    const dublin = computeLocalCutoffUtc({
      dateIsoOrDate: "2026-06-15T00:00:00.000Z",
      cutoffLocalTime: "09:00",
      timezone: "Europe/Dublin",
    });
    // June: NY is EDT (UTC-4 -> 13:00Z), Dublin is IST (UTC+1 -> 08:00Z)
    expect(ny.toISOString()).toBe("2026-06-15T13:00:00.000Z");
    expect(dublin.toISOString()).toBe("2026-06-15T08:00:00.000Z");
  });

  it("never fakes unsupported APIs (Slack Free, 1Password Delete, Intune MAA 403)", async () => {
    const target = {
      employeeId: "emp-1",
      email: "marcus.vance@acmecloud.io",
      fullName: "Marcus Vance",
      deviceSerial: "PF3X99K12LEN",
      mdmDeviceId: "intune-dev-8812",
    };

    const slackFreeOutcome = await slackConnector.executeAction(
      {
        tenantId: "t1",
        provider: "slack",
        mode: "sandbox",
        planTier: "free_pro",
        config: {},
        credentials: { scimToken: "xoxp-test" },
      },
      "disable_user",
      target
    );
    expect(slackFreeOutcome.outcome).toBe("manual_required");

    const onePassDelete = await onepasswordConnector.executeAction(
      {
        tenantId: "t1",
        provider: "onepassword",
        mode: "sandbox",
        planTier: "business_scim",
        config: {},
        credentials: { scimToken: "1p-test" },
      },
      "delete_account",
      target
    );
    expect(onePassDelete.outcome).toBe("manual_required");

    sandboxHandle.state.faults.set("intune", "intune_maa_403");
    const intuneMaa = await intuneConnector.executeAction(
      {
        tenantId: "t1",
        provider: "intune",
        mode: "sandbox",
        planTier: "intune_p1",
        config: {},
        credentials: { accessToken: "graph-token" },
      },
      "wipe_device",
      target
    );
    expect(intuneMaa.outcome).toBe("manual_required");
    if (intuneMaa.outcome === "manual_required") {
      expect(intuneMaa.details.maaBlocked).toBe(true);
    }
    sandboxHandle.state.faults.delete("intune");
  });

  it("executes end-to-end Kill-Switch offboarding over BullMQ+Redis, Dual Control, Discovery, MDM & Residual Scan", async () => {
    const db = getDb();
    const tenant = await provisionTenant(db, {
      slug: "phase2-sandbox-co",
      name: "Sandbox Verified Corp",
      requireAdminMfa: false,
      breakGlassEnabled: true,
    });

    await createTenantAdminUser(db, {
      tenantId: tenant.id,
      email: "admin1@sandbox.co",
      name: "Admin One",
      password: "PasswordAdminOne!2026",
      role: "OWNER",
    });
    await createTenantAdminUser(db, {
      tenantId: tenant.id,
      email: "admin2@sandbox.co",
      name: "Admin Two",
      password: "PasswordAdminTwo!2026",
      role: "ADMIN",
    });

    const login1 = await loginWithPassword(db, {
      email: "admin1@sandbox.co",
      password: "PasswordAdminOne!2026",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    const login2 = await loginWithPassword(db, {
      email: "admin2@sandbox.co",
      password: "PasswordAdminTwo!2026",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });
    const ctx1 = await authenticateSessionToken(db, login1.rawSessionToken, "127.0.0.1");
    const ctx2 = await authenticateSessionToken(db, login2.rawSessionToken, "127.0.0.1");

    // Configure connectors against local Sandbox HTTP Harness
    const sandboxConfigs: Array<{
      provider: string;
      creds: Record<string, unknown>;
      config: Record<string, unknown>;
      planTier: string;
    }> = [
      { provider: "entra_id", creds: { tenantDirectoryId: "t1", clientId: "c1", clientSecret: "s1" }, config: {}, planTier: "m365_e5" },
      { provider: "google_workspace", creds: { clientEmail: "sa@test.iam.gserviceaccount.com", privateKey: "sandbox-hmac-key", delegatedAdminEmail: "admin@acmecloud.io" }, config: { primaryDomain: "acmecloud.io" }, planTier: "enterprise_plus" },
      { provider: "okta", creds: { apiToken: "okta-test" }, config: {}, planTier: "lifecycle" },
      { provider: "slack", creds: { scimToken: "slack-scim-test" }, config: {}, planTier: "enterprise_grid" },
      { provider: "github", creds: { token: "gh-test" }, config: { orgSlug: "acme-cloud" }, planTier: "enterprise" },
      { provider: "aws_iam", creds: { accessKeyId: "AKIA_TEST", secretAccessKey: "SECRET_TEST" }, config: { awsRegion: "us-east-1" }, planTier: "aws_org" },
      { provider: "zoom", creds: { accountId: "z1", clientId: "zc1", clientSecret: "zs1" }, config: {}, planTier: "business_enterprise" },
      { provider: "salesforce", creds: { accessToken: "sf-test" }, config: {}, planTier: "enterprise" },
      { provider: "atlassian", creds: { apiKey: "atl-test" }, config: { orgId: "org-1" }, planTier: "scim_guard" },
      { provider: "onepassword", creds: { scimToken: "1p-test" }, config: {}, planTier: "business_scim" },
      { provider: "jamf", creds: { clientId: "j1", clientSecret: "js1" }, config: {}, planTier: "jamf_pro" },
    ];

    for (const sc of sandboxConfigs) {
      const adapter = listConnectorAdapters().find((a) => a.provider === sc.provider)!;
      const enc = await encryptIntegrationCredentials(db, tenant.id, sc.creds);
      await db.insert(integrations).values({
        tenantId: tenant.id,
        provider: sc.provider,
        displayName: adapter.displayName,
        category: adapter.category,
        enabled: true,
        mode: "sandbox",
        planTier: sc.planTier,
        config: sc.config,
        credentialsEncrypted: enc.ciphertext,
        credentialsKeyVersion: enc.keyVersion,
        capabilities: adapter.defaultCapabilities,
        lastStatus: "connected",
      });
    }

    const [marcus] = await db
      .insert(employees)
      .values({
        tenantId: tenant.id,
        email: "marcus.vance@acmecloud.io",
        fullName: "Marcus Vance",
        department: "Platform",
        title: "Staff SRE",
        timezone: "America/New_York",
        managerEmail: "admin1@sandbox.co",
        isPrivileged: true,
        isFirstUserOrOwner: true,
        externalIdentities: {
          entra_id: { externalId: "entra-marcus-1042" },
          github: { username: "mvance-acme" },
          aws_iam: { username: "marcus.vance" },
          atlassian: { externalId: "atl-U04MARCUS", managedByIdp: true },
        },
      })
      .returning();

    const [macbook] = await db
      .insert(devices)
      .values({
        tenantId: tenant.id,
        employeeId: marcus!.id,
        mdmProvider: "jamf",
        mdmDeviceId: "jamf-comp-409",
        serialNumber: "FVFF302PQ6L4",
        hostname: "ACME-MBP-1042",
        platform: "macos",
      })
      .returning();

    // Run Shadow SaaS Discovery Scan against Sandbox Google Workspace & GitHub!
    const discoveryRes = await runShadowDiscoveryScan(db, ctx1, marcus!.id);
    expect(discoveryRes.newFindings).toBeGreaterThanOrEqual(3);

    // Start live BullMQ + Redis worker!
    const workerRuntime = startBullMqWorker({
      workerId: "vitest-bullmq-worker",
      concurrency: 6,
    });

    try {
      // Initiate Immediate Termination (Kill-Switch) with 0 holding days so we can test full lifecycle through deletion!
      const initRes = await initiateLifecycleRun(db, {
        tenantId: tenant.id,
        actor: {
          actorType: "admin_user",
          actorId: ctx1.actorId,
          actorLabel: ctx1.actorEmail,
          authCtx: ctx1,
        },
        input: {
          employeeId: marcus!.id,
          workflowType: "immediate_termination",
          delegateEmail: "admin1@sandbox.co",
          holdingPeriodDays: 0,
          autoWipeDevices: true,
        },
        dispatcher: workerRuntime.dispatcher,
      });

      expect(initRes.risk.score).toBeGreaterThanOrEqual(75);
      expect(initRes.risk.level).toBe("critical");

      // Wait for BullMQ worker to complete automated kill-switch revocations & reach approval/manual gates
      let reachedReadyGate = false;
      for (let i = 0; i < 150; i++) {
        await new Promise((r) => setTimeout(r, 200));
        const tasks = await db
          .select()
          .from(workflowTasks)
          .where(eq(workflowTasks.runId, initRes.run.id));
        const expectedDone = [
          "disable_entra_id",
          "disable_google_workspace",
          "disable_okta",
          "revoke_oauth_google_workspace",
          "deprovision_slack",
          "deprovision_github",
          "deprovision_aws_iam",
          "deprovision_salesforce",
        ];
        const allAutomatedDone = expectedDone.every(
          (key) => tasks.find((t) => t.stepKey === key)?.status === "succeeded"
        );
        const m365Mail = tasks.find((t) => t.stepKey === "m365_shared_mailbox_handoff");
        const sfTransfer = tasks.find((t) => t.stepKey === "transfer_salesforce_assets");
        if (
          allAutomatedDone &&
          m365Mail?.status === "manual_required" &&
          sfTransfer?.status === "manual_required"
        ) {
          reachedReadyGate = true;
          break;
        }
      }
      if (!reachedReadyGate) {
        const snapshotTasks = await db
          .select()
          .from(workflowTasks)
          .where(eq(workflowTasks.runId, initRes.run.id));
        console.log(
          "TIMED OUT TASK STATES:",
          snapshotTasks.map((t) => ({ stepKey: t.stepKey, status: t.status, err: t.errorMessage }))
        );
      }
      expect(reachedReadyGate).toBe(true);

      // Verify Sandbox HTTP state ACTUALLY mutated!
      expect(sandboxHandle.state.entraUsers.get("marcus.vance@acmecloud.io")?.accountEnabled).toBe(false);
      expect(sandboxHandle.state.googleUsers.get("marcus.vance@acmecloud.io")?.suspended).toBe(true);
      expect(sandboxHandle.state.googleUsers.get("marcus.vance@acmecloud.io")?.tokens).toHaveLength(0);
      expect(sandboxHandle.state.oktaUsers.get("marcus.vance@acmecloud.io")?.status).toBe("DEPROVISIONED");
      expect(sandboxHandle.state.slackUsers.get("marcus.vance@acmecloud.io")?.active).toBe(false);
      expect(sandboxHandle.state.githubMembers.has("mvance-acme")).toBe(false);
      expect(sandboxHandle.state.awsKeys.get("marcus.vance")?.[0]?.Status).toBe("Inactive");

      // Verify snapshot was captured for potential Rehire
      const snapshots = await db
        .select()
        .from(employeeAccessSnapshots)
        .where(eq(employeeAccessSnapshots.employeeId, marcus!.id));
      expect(snapshots.length).toBeGreaterThanOrEqual(1);

      // Verify honest manual_required steps (Exchange Shared Mailbox + Salesforce Mass Transfer Records)!
      const runTasks = await db
        .select()
        .from(workflowTasks)
        .where(eq(workflowTasks.runId, initRes.run.id));
      const m365Step = runTasks.find((t) => t.stepKey === "m365_shared_mailbox_handoff");
      const sfStep = runTasks.find((t) => t.stepKey === "transfer_salesforce_assets");
      expect(m365Step?.status).toBe("manual_required");
      expect(m365Step?.manualInstructions).toContain("Set-Mailbox");
      expect(sfStep?.status).toBe("manual_required");
      expect(sfStep?.manualInstructions).toContain("Mass Transfer Records");

      // Remediate manual tasks
      await remediateManualTask(db, ctx1, {
        taskId: m365Step!.id,
        resolution: "mark_resolved",
        remediationNote: "Executed Set-Mailbox -Type Shared in Exchange PowerShell",
        dispatcher: workerRuntime.dispatcher,
      });
      await remediateManualTask(db, ctx1, {
        taskId: sfStep!.id,
        resolution: "mark_resolved",
        remediationNote: "Reassigned open Salesforce Opportunities via Mass Transfer Records",
        dispatcher: workerRuntime.dispatcher,
      });

      // Test Dual-Control Enforcement on Approvals: same admin CANNOT approve twice!
      const pendingApprovals = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.runId, initRes.run.id));

      for (const appReq of pendingApprovals) {
        if (appReq.status === "approved") continue;
        await submitApprovalDecision(db, ctx1, {
          approvalId: appReq.id,
          decision: "approved",
          comment: "Admin 1 verified",
          dispatcher: workerRuntime.dispatcher,
        });
        if (appReq.requiredApprovals === 2) {
          await expect(
            submitApprovalDecision(db, ctx1, {
              approvalId: appReq.id,
              decision: "approved",
              comment: "Self-approval attempt",
            })
          ).rejects.toThrow("Dual-control policy violation");

          await submitApprovalDecision(db, ctx2, {
            approvalId: appReq.id,
            decision: "approved",
            comment: "Admin 2 independent sign-off",
            dispatcher: workerRuntime.dispatcher,
          });
        }
      }

      // Wait for residual scan + final_cleanup (including Jamf wipe & 1Password manual deletion notice)
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 200));
        const checks = await db
          .select()
          .from(residualAccessChecks)
          .where(eq(residualAccessChecks.runId, initRes.run.id));
        const finalGws = (
          await db
            .select()
            .from(workflowTasks)
            .where(eq(workflowTasks.runId, initRes.run.id))
        ).find((t) => t.stepKey === "final_delete_google_workspace");
        if (checks.length > 0 && finalGws?.status === "succeeded") {
          break;
        }
      }

      const [residual] = await db
        .select()
        .from(residualAccessChecks)
        .where(eq(residualAccessChecks.runId, initRes.run.id))
        .limit(1);
      expect(residual).toBeDefined();
      expect(residual!.overallStatus).toBe("clean");

      // Jamf MacBook erase should have been triggered!
      expect(sandboxHandle.state.jamfDevices.get("jamf-comp-409")?.actionLog).toContain("erase");

      // Verify device manual command fallback works cleanly too
      const lockCmd = await executeDeviceCommand(db, ctx1, {
        deviceId: macbook!.id,
        command: "lock",
      });
      expect(lockCmd.device.lockState).toBe("locked");

      // Verify Legal Hold blocks GDPR purge until formally released
      const hold = await placeLegalHold(db, ctx1, {
        employeeId: marcus!.id,
        caseReference: "LIT-2026-999",
        matterName: "Trade Secret Audit",
        reason: "Preservation notice",
      });
      await expect(executeGdprEmployeePurge(db, ctx1, marcus!.id)).rejects.toThrow(
        "GDPR purge blocked"
      );

      await releaseLegalHold(db, ctx1, {
        holdId: hold.id,
        releaseReason: "Matter settled",
      });
      const purged = await executeGdprEmployeePurge(db, ctx1, marcus!.id);
      expect(purged.fullName).toBe("GDPR Purged Subject");

      // Verify entire tenant audit ledger hash chain & HMAC signatures!
      const auditVerify = await verifyTenantAuditLedger(db, tenant.id);
      expect(auditVerify.valid).toBe(true);
      expect(auditVerify.checkedCount).toBeGreaterThan(10);
    } finally {
      await workerRuntime.stop();
    }
  });
});
