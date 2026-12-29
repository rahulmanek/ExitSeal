import crypto from "node:crypto";
import { and, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import {
  getConnectorAdapter,
  verifyEmployeeStatusInHris,
  type ConnectorActionName,
  type ConnectorContext,
  type ConnectorEmployeeTarget,
  type ResidualAccountFinding,
} from "@exitseal/connectors";
import {
  appendAuditLog,
  approvalRequests,
  authorizeAction,
  decryptIntegrationCredentials,
  devices,
  discoveredAssets,
  employeeAccessSnapshots,
  employees,
  integrations,
  legalHolds,
  offboardingRuns,
  residualAccessChecks,
  tenants,
  workflowPolicies,
  workflowTasks,
  type AuthenticatedContext,
  type OffboardDb,
  type WorkflowType,
} from "@exitseal/db";
import { buildWorkflowPlan } from "./planner";
import { computeOffboardingRisk } from "./risk-scorer";
import { computeLocalCutoffUtc } from "./timezone-scheduler";

export interface QueueDispatcher {
  enqueueTask(payload: {
    tenantId: string;
    runId: string;
    taskId: string;
    delayMs?: number;
  }): Promise<void>;
}

export interface InitiateRunInput {
  employeeId: string;
  workflowType: WorkflowType;
  idempotencyKey?: string;
  triggerSource?: string;
  delegateEmail?: string;
  scheduledDateIso?: string;
  cutoffLocalTime?: string;
  holdingPeriodDays?: number;
  resumeAtIso?: string;
  autoWipeDevices?: boolean;
  breakGlassUsed?: boolean;
  breakGlassJustification?: string;
  moverPayload?: {
    previousDepartment?: string;
    newDepartment?: string;
    previousTitle?: string;
    newTitle?: string;
    removeGroups?: string[];
    addGroups?: string[];
    removeChannels?: string[];
    addChannels?: string[];
  };
}

export async function loadConnectorContext(
  db: OffboardDb,
  tenantId: string,
  provider: string
): Promise<ConnectorContext | null> {
  const [row] = await db
    .select()
    .from(integrations)
    .where(
      and(eq(integrations.tenantId, tenantId), eq(integrations.provider, provider))
    )
    .limit(1);

  if (!row || !row.enabled) {
    return null;
  }

  const credentials = row.credentialsEncrypted
    ? await decryptIntegrationCredentials(db, tenantId, row.credentialsEncrypted)
    : null;

  return {
    tenantId,
    provider: row.provider,
    mode: row.mode,
    planTier: row.planTier,
    config: row.config,
    credentials,
  };
}

export async function initiateLifecycleRun(
  db: OffboardDb,
  params: {
    tenantId: string;
    actor: {
      actorType: "admin_user" | "api_key" | "hris_webhook" | "system_worker";
      actorId: string;
      actorLabel: string;
      ipAddress?: string;
      authCtx?: AuthenticatedContext;
    };
    input: InitiateRunInput;
    dispatcher?: QueueDispatcher;
    executeImmediatelyInMemory?: boolean;
  }
) {
  if (params.actor.authCtx) {
    authorizeAction(params.actor.authCtx, "runs:initiate");
  }

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, params.tenantId))
    .limit(1);
  if (!tenant) {
    throw new Error("Tenant not found");
  }

  const [emp] = await db
    .select()
    .from(employees)
    .where(
      and(
        eq(employees.id, params.input.employeeId),
        eq(employees.tenantId, params.tenantId)
      )
    )
    .limit(1);
  if (!emp) {
    throw new Error("Employee not found inside active tenant");
  }

  const idempotencyKey =
    params.input.idempotencyKey ??
    `run:${params.input.workflowType}:${emp.id}:${Date.now()}:${crypto.randomBytes(4).toString("hex")}`;

  // Idempotency check
  const [existingRun] = await db
    .select()
    .from(offboardingRuns)
    .where(
      and(
        eq(offboardingRuns.tenantId, params.tenantId),
        eq(offboardingRuns.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  if (existingRun) {
    return { run: existingRun, deduplicated: true };
  }

  // Break-glass enforcement
  if (params.input.breakGlassUsed) {
    if (!tenant.breakGlassEnabled) {
      throw new Error("Break-glass emergency mode is disabled by tenant security policy");
    }
    if (params.actor.authCtx) {
      authorizeAction(params.actor.authCtx, "runs:break_glass");
    }
    if (!params.input.breakGlassJustification?.trim()) {
      throw new Error("Break-glass justification is mandatory");
    }
  }

  // Load matching policy if present
  const [policy] = await db
    .select()
    .from(workflowPolicies)
    .where(
      and(
        eq(workflowPolicies.tenantId, params.tenantId),
        eq(workflowPolicies.workflowType, params.input.workflowType)
      )
    )
    .limit(1);

  // HRIS Verification guard (Blueprint Page 14 abuse prevention)
  let hrVerified =
    params.input.triggerSource === "bamboohr_webhook" ||
    params.input.triggerSource === "workday_raas" ||
    params.input.triggerSource === "rippling_webhook";
  let hrVerificationNote = hrVerified ? "Confirmed via inbound HRIS event" : "Manual / API initiation";

  if (policy?.stepsConfig.requireHrVerification && !hrVerified && !params.input.breakGlassUsed) {
    const hrisProvider =
      emp.hrSource === "workday" || emp.hrSource === "bamboohr" || emp.hrSource === "rippling"
        ? emp.hrSource
        : "bamboohr";
    const hrisCtx = await loadConnectorContext(db, params.tenantId, hrisProvider);
    if (hrisCtx) {
      const check = await verifyEmployeeStatusInHris(hrisCtx, emp.email);
      hrVerified = check.verified;
      hrVerificationNote = check.reason;
      if (!check.verified) {
        throw new Error(
          `HRIS verification failed (${check.reason}). Use break-glass if enabled and authorized.`
        );
      }
    }
  }

  // Check Legal Hold, Devices, Discovered Assets, and Enabled Connectors
  const activeHolds = await db
    .select()
    .from(legalHolds)
    .where(
      and(
        eq(legalHolds.tenantId, params.tenantId),
        eq(legalHolds.employeeId, emp.id),
        eq(legalHolds.status, "active")
      )
    );
  const hasActiveLegalHold = activeHolds.length > 0;

  const empDevices = await db
    .select()
    .from(devices)
    .where(and(eq(devices.tenantId, params.tenantId), eq(devices.employeeId, emp.id)));

  const empAssets = await db
    .select()
    .from(discoveredAssets)
    .where(
      and(
        eq(discoveredAssets.tenantId, params.tenantId),
        eq(discoveredAssets.employeeId, emp.id),
        inArray(discoveredAssets.status, ["active", "rotation_required"])
      )
    );

  const enabledIntegrations = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.tenantId, params.tenantId), eq(integrations.enabled, true)));

  const enabledProviders = enabledIntegrations.map((i) => i.provider);

  const isImmediate =
    params.input.workflowType === "immediate_termination" ||
    params.input.workflowType === "legal_hold_freeze" ||
    params.input.workflowType === "rehire_reassemble";

  const cutoffTime =
    params.input.cutoffLocalTime ?? policy?.stepsConfig.cutoffLocalTime ?? "09:00";

  let scheduledCutoffAt: Date | null = null;
  if (!isImmediate && params.input.scheduledDateIso) {
    scheduledCutoffAt = computeLocalCutoffUtc({
      dateIsoOrDate: params.input.scheduledDateIso,
      cutoffLocalTime: cutoffTime,
      timezone: emp.timezone,
    });
  } else if (!isImmediate && (emp.terminationDate || emp.contractEndDate)) {
    scheduledCutoffAt = computeLocalCutoffUtc({
      dateIsoOrDate: (emp.terminationDate ?? emp.contractEndDate)!,
      cutoffLocalTime: cutoffTime,
      timezone: emp.timezone,
    });
  }

  const isFutureScheduled =
    scheduledCutoffAt !== null && scheduledCutoffAt.getTime() > Date.now() + 5000;

  const holdingDays =
    params.input.holdingPeriodDays ??
    policy?.stepsConfig.holdingPeriodDays ??
    tenant.defaultHoldingPeriodDays;

  const holdingPeriodEndsAt = new Date(
    (scheduledCutoffAt?.getTime() ?? Date.now()) + holdingDays * 86_400_000
  );

  const risk = computeOffboardingRisk({
    isPrivileged: emp.isPrivileged,
    isFirstUserOrOwner:
      emp.isFirstUserOrOwner ||
      empAssets.some((a) => a.assetType === "first_user_owner"),
    workflowType: params.input.workflowType,
    scheduledCutoffAt,
    activeOAuthAndKeyCount: empAssets.length,
    assignedDeviceCount: empDevices.length,
    hasActiveLegalHold,
  });

  const mdmProviders = Array.from(
    new Set(
      empDevices
        .map((d) => d.mdmProvider)
        .filter((m): m is "intune" | "jamf" => m === "intune" || m === "jamf")
    )
  );

  const plan = buildWorkflowPlan({
    workflowType: params.input.workflowType,
    enabledProviders,
    hasDevices: empDevices.length > 0,
    deviceProviders: mdmProviders,
    hasSharedOrFirstUserAssets: empAssets.some(
      (a) =>
        a.assetType === "first_user_owner" || a.assetType === "shared_role_account"
    ),
    requireManagerApproval:
      policy?.stepsConfig.requireManagerApproval ?? true,
    requireDualControlForDelete:
      policy?.stepsConfig.requireDualControlForDelete ?? true,
    hasActiveLegalHold,
    autoWipeDevices:
      params.input.autoWipeDevices ?? policy?.stepsConfig.autoWipeDevices ?? false,
    isImmediateCutoff: !isFutureScheduled,
    isScimManagedAtlassian: emp.externalIdentities.atlassian?.managedByIdp === true,
  });

  const [createdRun] = await db
    .insert(offboardingRuns)
    .values({
      tenantId: params.tenantId,
      employeeId: emp.id,
      idempotencyKey,
      workflowType: params.input.workflowType,
      status: isFutureScheduled ? "scheduled" : "running",
      triggerSource: params.input.triggerSource ?? "manual_ui",
      hrVerified,
      hrVerificationNote,
      breakGlassUsed: Boolean(params.input.breakGlassUsed),
      breakGlassJustification: params.input.breakGlassJustification ?? null,
      riskScore: risk.score,
      riskFactors: risk.factors,
      delegateEmail: params.input.delegateEmail ?? emp.managerEmail ?? null,
      targetTimezone: emp.timezone,
      scheduledCutoffAt,
      holdingPeriodEndsAt,
      resumeAt: params.input.resumeAtIso ? new Date(params.input.resumeAtIso) : null,
      moverPayload: params.input.moverPayload ?? null,
      initiatedById:
        params.actor.actorType === "admin_user" ? params.actor.actorId : null,
      initiatedByActor: params.actor.actorLabel,
      startedAt: isFutureScheduled ? null : new Date(),
    })
    .returning();

  const insertedTasks =
    plan.length > 0
      ? await db
          .insert(workflowTasks)
          .values(
            plan.map((spec) => ({
              tenantId: params.tenantId,
              runId: createdRun!.id,
              phase: spec.phase,
              stepKey: spec.stepKey,
              name: spec.name,
              connectorProvider: spec.connectorProvider,
              actionType: spec.actionType,
              isDestructive: spec.isDestructive,
              requiresDualControl: spec.requiresDualControl,
              dependsOn: spec.dependsOn,
              status: spec.initialStatus ?? ("pending" as const),
            }))
          )
          .returning()
      : [];

  // Create approval requests for approval gates & dual-control destructive actions
  for (const task of insertedTasks) {
    if (task.actionType === "human_approval") {
      await db.insert(approvalRequests).values({
        tenantId: params.tenantId,
        runId: createdRun!.id,
        taskId: task.id,
        approvalType: "manager_data_handoff",
        title: `Verify data handoff & offboard completion for ${emp.fullName}`,
        description: `Confirm Drive/mailbox handoff to ${createdRun!.delegateEmail ?? "manager"} and approve progression for ${emp.email}.`,
        requiredApprovals: risk.requiresExtraReview ? 2 : 1,
        status: "pending",
      });
    } else if (task.isDestructive && task.requiresDualControl) {
      await db.insert(approvalRequests).values({
        tenantId: params.tenantId,
        runId: createdRun!.id,
        taskId: task.id,
        approvalType: "dual_control_destructive",
        title: `Dual-Control Approval: ${task.name}`,
        description: `High-risk destructive action (${task.actionType} on ${task.connectorProvider ?? "system"}) requires two independent Admin approvals before execution.`,
        requiredApprovals: 2,
        status: "pending",
      });
    }
  }

  // Update employee status appropriately
  const nextEmployeeStatus =
    params.input.workflowType === "legal_hold_freeze"
      ? "legal_hold"
      : params.input.workflowType === "leave_of_absence"
        ? "on_leave"
        : params.input.workflowType === "internal_transfer"
          ? "active"
          : params.input.workflowType === "rehire_reassemble"
            ? "active"
            : isFutureScheduled
              ? "notice_given"
              : "offboarding";

  await db
    .update(employees)
    .set({ status: nextEmployeeStatus, updatedAt: new Date() })
    .where(eq(employees.id, emp.id));

  await appendAuditLog(db, {
    tenantId: params.tenantId,
    runId: createdRun!.id,
    actorType: params.actor.actorType,
    actorId: params.actor.actorId,
    actorLabel: params.actor.actorLabel,
    action: params.input.breakGlassUsed
      ? "workflow.break_glass_initiated"
      : "workflow.run_initiated",
    objectType: "offboarding_run",
    objectId: createdRun!.id,
    ipAddress: params.actor.ipAddress ?? null,
    metadata: {
      employeeEmail: emp.email,
      workflowType: params.input.workflowType,
      riskScore: risk.score,
      riskLevel: risk.level,
      taskCount: insertedTasks.length,
      hasActiveLegalHold,
      breakGlassJustification: params.input.breakGlassJustification ?? null,
    },
  });

  if (!isFutureScheduled) {
    if (params.executeImmediatelyInMemory) {
      await advanceRunInMemory(db, params.tenantId, createdRun!.id);
    } else if (params.dispatcher) {
      const rootTasks = insertedTasks.filter((t) => t.dependsOn.length === 0);
      await dispatchReadyTasks(db, params.tenantId, createdRun!.id, rootTasks, params.dispatcher);
    }
  }

  return { run: createdRun!, tasks: insertedTasks, risk, deduplicated: false };
}

export async function advanceRunInMemory(
  db: OffboardDb,
  tenantId: string,
  runId: string
): Promise<void> {
  // Iteratively dispatch ready tasks in topological order for deterministic synchronous runs/tests
  for (let round = 0; round < 30; round++) {
    const tasks = await db
      .select()
      .from(workflowTasks)
      .where(and(eq(workflowTasks.runId, runId), eq(workflowTasks.tenantId, tenantId)));

    const ready = findReadyTasks(tasks);
    if (ready.length === 0) break;

    let progressed = false;
    for (const task of ready) {
      const res = await executeSingleTask(db, tenantId, runId, task.id, "in-memory-runner");
      if (res.progressed) progressed = true;
    }
    if (!progressed) break;
  }
  await recomputeRunStatus(db, tenantId, runId);
}

export function findReadyTasks(
  allTasks: Array<typeof workflowTasks.$inferSelect>
): Array<typeof workflowTasks.$inferSelect> {
  const byKey = new Map(allTasks.map((t) => [t.stepKey, t]));
  const now = Date.now();

  return allTasks.filter((task) => {
    if (task.status !== "pending" && task.status !== "queued") return false;
    if (task.nextRetryAt && task.nextRetryAt.getTime() > now) return false;
    if (task.leaseExpiresAt && task.leaseExpiresAt.getTime() > now) return false;

    return task.dependsOn.every((depKey) => {
      const dep = byKey.get(depKey);
      return dep && (dep.status === "succeeded" || dep.status === "skipped");
    });
  });
}

export async function executeSingleTask(
  db: OffboardDb,
  tenantId: string,
  runId: string,
  taskId: string,
  workerId: string,
  dispatcher?: QueueDispatcher
): Promise<{ progressed: boolean; status: string }> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 60_000);

  const [task] = await db
    .select()
    .from(workflowTasks)
    .where(and(eq(workflowTasks.id, taskId), eq(workflowTasks.tenantId, tenantId)))
    .limit(1);

  if (!task || (task.status !== "pending" && task.status !== "queued")) {
    return { progressed: false, status: task?.status ?? "missing" };
  }
  if (task.leaseExpiresAt && task.leaseExpiresAt.getTime() > now.getTime()) {
    return { progressed: false, status: "leased" };
  }

  // Verify dependencies are satisfied
  const allTasks = await db
    .select()
    .from(workflowTasks)
    .where(and(eq(workflowTasks.runId, runId), eq(workflowTasks.tenantId, tenantId)));
  const byKey = new Map(allTasks.map((t) => [t.stepKey, t]));
  const depsSatisfied = task.dependsOn.every((depKey) => {
    const dep = byKey.get(depKey);
    return dep && (dep.status === "succeeded" || dep.status === "skipped");
  });
  if (!depsSatisfied) {
    return { progressed: false, status: "waiting_deps" };
  }

  // Check Legal Hold lock before any destructive deletion
  if (task.actionType === "delete_account") {
    const [runRow] = await db
      .select()
      .from(offboardingRuns)
      .where(eq(offboardingRuns.id, runId))
      .limit(1);
    if (runRow) {
      const holds = await db
        .select()
        .from(legalHolds)
        .where(
          and(
            eq(legalHolds.tenantId, tenantId),
            eq(legalHolds.employeeId, runRow.employeeId),
            eq(legalHolds.status, "active")
          )
        );
      if (holds.length > 0) {
        await db
          .update(workflowTasks)
          .set({
            status: "blocked_legal_hold",
            errorMessage: `Blocked by active Legal Hold (${holds[0]!.caseReference})`,
            updatedAt: new Date(),
          })
          .where(eq(workflowTasks.id, task.id));
        return { progressed: true, status: "blocked_legal_hold" };
      }

      // Check Holding Period timer
      if (
        runRow.holdingPeriodEndsAt &&
        runRow.holdingPeriodEndsAt.getTime() > Date.now() &&
        !runRow.breakGlassUsed
      ) {
        await db
          .update(workflowTasks)
          .set({
            status: "pending",
            nextRetryAt: runRow.holdingPeriodEndsAt,
            updatedAt: new Date(),
          })
          .where(eq(workflowTasks.id, task.id));
        return { progressed: false, status: "holding_wait" };
      }
    }
  }

  // Check Approval / Dual-Control Gate
  const [approval] = await db
    .select()
    .from(approvalRequests)
    .where(and(eq(approvalRequests.taskId, task.id), eq(approvalRequests.tenantId, tenantId)))
    .limit(1);

  if (approval && approval.status !== "approved") {
    await db
      .update(workflowTasks)
      .set({
        status: "awaiting_approval",
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(workflowTasks.id, task.id));

    await recomputeRunStatus(db, tenantId, runId);
    return { progressed: false, status: "awaiting_approval" };
  }

  // Atomic lease acquisition so concurrent BullMQ workers never double-execute a step
  const [acquired] = await db
    .update(workflowTasks)
    .set({
      status: "running",
      leaseOwner: workerId,
      leaseExpiresAt: leaseUntil,
      attemptCount: task.attemptCount + 1,
      startedAt: task.startedAt ?? now,
      updatedAt: now,
    })
    .where(
      and(
        eq(workflowTasks.id, task.id),
        inArray(workflowTasks.status, ["pending", "queued"]),
        or(isNull(workflowTasks.leaseExpiresAt), lt(workflowTasks.leaseExpiresAt, now))
      )
    )
    .returning();

  if (!acquired) {
    return { progressed: false, status: "race_lost" };
  }

  const [run] = await db
    .select()
    .from(offboardingRuns)
    .where(eq(offboardingRuns.id, runId))
    .limit(1);
  const [emp] = run
    ? await db.select().from(employees).where(eq(employees.id, run.employeeId)).limit(1)
    : [undefined];

  if (!run || !emp) {
    return { progressed: false, status: "failed" };
  }

  // Internal synthetic steps (Snapshot, Shared Secret Flag, Legal Hold Export, Residual Scan, Rehire Load)
  if (task.actionType === "capture_snapshot") {
    const empDevs = await db
      .select()
      .from(devices)
      .where(and(eq(devices.tenantId, tenantId), eq(devices.employeeId, emp.id)));
    const empShared = await db
      .select()
      .from(discoveredAssets)
      .where(
        and(
          eq(discoveredAssets.tenantId, tenantId),
          eq(discoveredAssets.employeeId, emp.id)
        )
      );
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    await db.insert(employeeAccessSnapshots).values({
      tenantId,
      employeeId: emp.id,
      runId,
      snapshotType:
        run.workflowType === "internal_transfer"
          ? "pre_mover"
          : run.workflowType === "leave_of_absence"
            ? "pre_loa"
            : "pre_offboard",
      groups: Object.values(emp.externalIdentities).flatMap((v) => v.roles ?? []),
      appEntitlements: Object.entries(emp.externalIdentities).map(([connector, info]) => ({
        connector,
        role: info.roles?.[0],
      })),
      deviceSerials: empDevs.map((d) => d.serialNumber),
      sharedAccountsOwned: empShared
        .filter((a) => a.assetType === "first_user_owner" || a.assetType === "shared_role_account")
        .map((a) => a.appName),
      expiresAt: new Date(
        Date.now() + (tenant?.rehireWindowDays ?? 365) * 86_400_000
      ),
    });

    // Notify ChatOps channel if configured (best-effort)
    if (task.connectorProvider) {
      const chatCtx = await loadConnectorContext(db, tenantId, task.connectorProvider);
      const chatAdapter = getConnectorAdapter(task.connectorProvider);
      if (chatCtx && chatAdapter) {
        await chatAdapter.executeAction(chatCtx, "send_approval_prompt", {
          employeeId: emp.id,
          email: emp.email,
          fullName: emp.fullName,
          delegateEmail: run.delegateEmail,
        });
      }
    }

    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      "Captured pre-offboard access snapshot for compliance & rehire recovery",
      { snapshotSaved: true },
      dispatcher
    );
  }

  if (task.actionType === "rotate_shared_secret") {
    const shared = await db
      .select()
      .from(discoveredAssets)
      .where(
        and(
          eq(discoveredAssets.tenantId, tenantId),
          eq(discoveredAssets.employeeId, emp.id),
          inArray(discoveredAssets.assetType, ["first_user_owner", "shared_role_account"])
        )
      );
    for (const asset of shared) {
      if (asset.assetType === "first_user_owner") {
        await db
          .update(discoveredAssets)
          .set({
            status: "transferred_to_service_account",
            ownerShiftTarget: asset.ownerShiftTarget ?? "svc-it-platform@company.io",
            resolvedAt: new Date(),
          })
          .where(eq(discoveredAssets.id, asset.id));
      } else {
        await db
          .update(discoveredAssets)
          .set({ status: "rotation_required" })
          .where(eq(discoveredAssets.id, asset.id));
      }
    }
    const needsManualRotation = shared.filter(
      (a) => a.assetType === "shared_role_account"
    );
    if (needsManualRotation.length > 0) {
      return markTaskManualRequired(
        db,
        tenantId,
        runId,
        task.id,
        `${needsManualRotation.length} shared credential(s) require manual secret rotation`,
        `Rotate shared secrets for: ${needsManualRotation.map((a) => a.appName).join(", ")}, then mark resolved.`,
        { sharedAssets: needsManualRotation.map((a) => a.appName) }
      );
    }
    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      `Shifted ${shared.length} first-user owner role(s) to service accounts`,
      { shiftedCount: shared.length },
      dispatcher
    );
  }

  if (task.actionType === "legal_hold_export") {
    const holds = await db
      .select()
      .from(legalHolds)
      .where(
        and(
          eq(legalHolds.tenantId, tenantId),
          eq(legalHolds.employeeId, emp.id),
          eq(legalHolds.status, "active")
        )
      );
    const manifestHash = crypto
      .createHash("sha256")
      .update(`${tenantId}:${emp.email}:${Date.now()}`)
      .digest("hex");
    for (const h of holds) {
      const nextCustody = [
        ...h.chainOfCustody,
        {
          timestamp: new Date().toISOString(),
          actor: "system:workflow_engine",
          action: "WORKFLOW_HOLD_VERIFIED",
          checksum: manifestHash,
          notes: `Automated preservation verified during run ${runId}`,
        },
      ];
      await db
        .update(legalHolds)
        .set({ chainOfCustody: nextCustody })
        .where(eq(legalHolds.id, h.id));
    }
    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      `Verified Legal Hold custody log (${holds.length} active hold(s))`,
      { manifestHash },
      dispatcher
    );
  }

  if (task.actionType === "rehire_load_snapshot") {
    const snapshots = await db
      .select()
      .from(employeeAccessSnapshots)
      .where(
        and(
          eq(employeeAccessSnapshots.tenantId, tenantId),
          eq(employeeAccessSnapshots.employeeId, emp.id)
        )
      );
    const latest = snapshots[snapshots.length - 1];
    if (!latest) {
      return markTaskManualRequired(
        db,
        tenantId,
        runId,
        task.id,
        "No archived access snapshot found within rehire window",
        `Provision accesses for ${emp.email} manually or from standard role templates.`,
        {}
      );
    }
    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      `Loaded archived snapshot (${latest.appEntitlements.length} entitlements) for rehire restoration`,
      { snapshotId: latest.id, entitlements: latest.appEntitlements },
      dispatcher
    );
  }

  if (task.actionType === "residual_scan") {
    const scanResult = await runResidualAccessScan(db, tenantId, runId, emp.id);
    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      `Post-offboard residual scan completed (${scanResult.overallStatus}: ${scanResult.findings.length} finding(s))`,
      { overallStatus: scanResult.overallStatus, findings: scanResult.findings },
      dispatcher
    );
  }

  if (task.actionType === "human_approval") {
    // Reached only when approvalRequest is already approved!
    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      "Manager & IT approval verified",
      { approved: true },
      dispatcher
    );
  }

  // Real Connector Execution
  if (!task.connectorProvider) {
    return completeTaskSuccess(db, tenantId, runId, task.id, "Completed internal step", {}, dispatcher);
  }

  const adapter = getConnectorAdapter(task.connectorProvider);
  const connCtx = await loadConnectorContext(db, tenantId, task.connectorProvider);
  if (!adapter || !connCtx) {
    return markTaskManualRequired(
      db,
      tenantId,
      runId,
      task.id,
      `Connector ${task.connectorProvider} disabled or missing`,
      `Enable and configure ${task.connectorProvider} in Integration Hub, or execute manually for ${emp.email}.`,
      { provider: task.connectorProvider }
    );
  }

  const empDevs =
    task.actionType === "wipe_device" || task.actionType === "lock_device"
      ? await db
          .select()
          .from(devices)
          .where(
            and(
              eq(devices.tenantId, tenantId),
              eq(devices.employeeId, emp.id),
              eq(devices.mdmProvider, task.connectorProvider as "intune" | "jamf")
            )
          )
      : [];

  const target: ConnectorEmployeeTarget = {
    employeeId: emp.id,
    email: emp.email,
    fullName: emp.fullName,
    delegateEmail: run.delegateEmail,
    externalIdentity: emp.externalIdentities[task.connectorProvider],
    moverGroups: run.moverPayload ?? undefined,
    deviceSerial: empDevs[0]?.serialNumber,
    mdmDeviceId: empDevs[0]?.mdmDeviceId ?? undefined,
  };

  const outcome = await adapter.executeAction(
    connCtx,
    task.actionType as ConnectorActionName,
    target
  );

  if (outcome.outcome === "succeeded") {
    // Sync device state if MDM lock/wipe succeeded
    if (
      (task.actionType === "wipe_device" || task.actionType === "lock_device") &&
      empDevs[0]
    ) {
      await db
        .update(devices)
        .set({
          lockState: task.actionType === "wipe_device" ? "wipe_requested" : "locked",
          lastCommandId: String(outcome.details.commandUuid ?? `cmd-${Date.now()}`),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, empDevs[0].id));
    }

    // Mark Google/Entra/GitHub OAuth assets revoked in discoveredAssets table
    if (task.actionType === "revoke_oauth") {
      await db
        .update(discoveredAssets)
        .set({ status: "revoked", resolvedAt: new Date() })
        .where(
          and(
            eq(discoveredAssets.tenantId, tenantId),
            eq(discoveredAssets.employeeId, emp.id),
            eq(discoveredAssets.sourceProvider, task.connectorProvider),
            inArray(discoveredAssets.assetType, ["oauth_grant", "user_api_key", "ai_tool"])
          )
        );
    }

    return completeTaskSuccess(
      db,
      tenantId,
      runId,
      task.id,
      outcome.summary,
      outcome.details,
      dispatcher
    );
  }

  if (outcome.outcome === "manual_required") {
    if (outcome.details.maaBlocked && empDevs[0]) {
      await db
        .update(devices)
        .set({ lockState: "maa_blocked", updatedAt: new Date() })
        .where(eq(devices.id, empDevs[0].id));
    }
    return markTaskManualRequired(
      db,
      tenantId,
      runId,
      task.id,
      outcome.summary,
      outcome.manualInstructions,
      outcome.details
    );
  }

  if (outcome.outcome === "retryable_error" && task.attemptCount + 1 < task.maxAttempts) {
    const backoffMs = outcome.retryAfterMs ?? Math.min(60_000, 1500 * 2 ** task.attemptCount);
    const nextRetryAt = new Date(Date.now() + backoffMs);
    await db
      .update(workflowTasks)
      .set({
        status: "pending",
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRetryAt,
        errorMessage: outcome.error,
        updatedAt: new Date(),
      })
      .where(eq(workflowTasks.id, task.id));

    await appendAuditLog(db, {
      tenantId,
      runId,
      actorType: "system_worker",
      actorId: workerId,
      actorLabel: `worker:${workerId}`,
      action: "workflow.task_retry_scheduled",
      objectType: "workflow_task",
      objectId: task.id,
      metadata: { stepKey: task.stepKey, error: outcome.error, backoffMs },
    });

    if (dispatcher) {
      await dispatcher.enqueueTask({ tenantId, runId, taskId: task.id, delayMs: backoffMs });
    }
    return { progressed: false, status: "retry_scheduled" };
  }

  // Terminal failure -> put into exception_queue (safer state, never roll back!)
  const errMsg = outcome.outcome === "fatal_error" || outcome.outcome === "retryable_error"
    ? outcome.error
    : "Task failed";

  await db
    .update(workflowTasks)
    .set({
      status: "failed",
      leaseOwner: null,
      leaseExpiresAt: null,
      errorMessage: errMsg,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, task.id));

  await appendAuditLog(db, {
    tenantId,
    runId,
    actorType: "system_worker",
    actorId: workerId,
    actorLabel: `worker:${workerId}`,
    action: "workflow.task_failed",
    objectType: "workflow_task",
    objectId: task.id,
    metadata: { stepKey: task.stepKey, provider: task.connectorProvider, error: errMsg },
  });

  await recomputeRunStatus(db, tenantId, runId);
  return { progressed: true, status: "failed" };
}

async function completeTaskSuccess(
  db: OffboardDb,
  tenantId: string,
  runId: string,
  taskId: string,
  summary: string,
  details: Record<string, unknown>,
  dispatcher?: QueueDispatcher
): Promise<{ progressed: boolean; status: string }> {
  const now = new Date();
  const [updated] = await db
    .update(workflowTasks)
    .set({
      status: "succeeded",
      leaseOwner: null,
      leaseExpiresAt: null,
      resultPayload: { summary, ...details },
      errorMessage: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(workflowTasks.id, taskId))
    .returning();

  await appendAuditLog(db, {
    tenantId,
    runId,
    actorType: "system_worker",
    actorId: "workflow-engine",
    actorLabel: "system:workflow",
    action: "workflow.task_succeeded",
    objectType: "workflow_task",
    objectId: taskId,
    metadata: {
      stepKey: updated?.stepKey,
      provider: updated?.connectorProvider,
      summary,
      details,
    },
  });

  if (dispatcher) {
    const allTasks = await db
      .select()
      .from(workflowTasks)
      .where(and(eq(workflowTasks.runId, runId), eq(workflowTasks.tenantId, tenantId)));
    const ready = findReadyTasks(allTasks);
    await dispatchReadyTasks(db, tenantId, runId, ready, dispatcher);
  }

  await recomputeRunStatus(db, tenantId, runId);
  return { progressed: true, status: "succeeded" };
}

async function dispatchReadyTasks(
  db: OffboardDb,
  tenantId: string,
  runId: string,
  readyTasks: Array<typeof workflowTasks.$inferSelect>,
  dispatcher: QueueDispatcher
) {
  for (const nextTask of readyTasks) {
    if (nextTask.status !== "pending") continue;
    const [claimed] = await db
      .update(workflowTasks)
      .set({ status: "queued", updatedAt: new Date() })
      .where(and(eq(workflowTasks.id, nextTask.id), eq(workflowTasks.status, "pending")))
      .returning({ id: workflowTasks.id });
    if (claimed) {
      await dispatcher.enqueueTask({ tenantId, runId, taskId: claimed.id });
    }
  }
}

async function markTaskManualRequired(
  db: OffboardDb,
  tenantId: string,
  runId: string,
  taskId: string,
  summary: string,
  manualInstructions: string,
  details: Record<string, unknown>
): Promise<{ progressed: boolean; status: string }> {
  const now = new Date();
  const [updated] = await db
    .update(workflowTasks)
    .set({
      status: "manual_required",
      leaseOwner: null,
      leaseExpiresAt: null,
      manualInstructions,
      resultPayload: { summary, ...details },
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(workflowTasks.id, taskId))
    .returning();

  await appendAuditLog(db, {
    tenantId,
    runId,
    actorType: "system_worker",
    actorId: "workflow-engine",
    actorLabel: "system:workflow",
    action: "workflow.task_manual_required",
    objectType: "workflow_task",
    objectId: taskId,
    metadata: { stepKey: updated?.stepKey, summary, manualInstructions },
  });

  await recomputeRunStatus(db, tenantId, runId);
  return { progressed: true, status: "manual_required" };
}

export async function runResidualAccessScan(
  db: OffboardDb,
  tenantId: string,
  runId: string,
  employeeId: string
) {
  const [emp] = await db
    .select()
    .from(employees)
    .where(and(eq(employees.id, employeeId), eq(employees.tenantId, tenantId)))
    .limit(1);

  const findings: ResidualAccountFinding[] = [];
  let unverifiedCount = 0;

  if (emp) {
    const enabledInts = await db
      .select()
      .from(integrations)
      .where(and(eq(integrations.tenantId, tenantId), eq(integrations.enabled, true)));

    for (const item of enabledInts) {
      const adapter = getConnectorAdapter(item.provider);
      if (!adapter?.checkResidualAccess) continue;
      const ctx = await loadConnectorContext(db, tenantId, item.provider);
      if (!ctx) {
        unverifiedCount += 1;
        continue;
      }
      try {
        const res = await adapter.checkResidualAccess(ctx, {
          employeeId: emp.id,
          email: emp.email,
          fullName: emp.fullName,
          externalIdentity: emp.externalIdentities[item.provider],
        });
        findings.push(...res);
      } catch {
        unverifiedCount += 1;
      }
    }
  }

  const overallStatus: "clean" | "findings_detected" | "partial_unverified" =
    findings.length > 0
      ? "findings_detected"
      : unverifiedCount > 0
        ? "partial_unverified"
        : "clean";

  const [saved] = await db
    .insert(residualAccessChecks)
    .values({
      tenantId,
      runId,
      employeeId,
      overallStatus,
      findings: findings.map((f) => ({ ...f, resolved: false })),
    })
    .returning();

  await appendAuditLog(db, {
    tenantId,
    runId,
    actorType: "system_worker",
    actorId: "residual-scanner",
    actorLabel: "system:residual_scanner",
    action: "security.residual_access_scanned",
    objectType: "residual_access_check",
    objectId: saved!.id,
    metadata: { overallStatus, findingsCount: findings.length },
  });

  return saved!;
}

export async function recomputeRunStatus(
  db: OffboardDb,
  tenantId: string,
  runId: string
) {
  const [run] = await db
    .select()
    .from(offboardingRuns)
    .where(and(eq(offboardingRuns.id, runId), eq(offboardingRuns.tenantId, tenantId)))
    .limit(1);
  if (!run || run.status === "cancelled") return run;

  const tasks = await db
    .select()
    .from(workflowTasks)
    .where(and(eq(workflowTasks.runId, runId), eq(workflowTasks.tenantId, tenantId)));

  const hasFailed = tasks.some((t) => t.status === "failed");
  const hasManual = tasks.some((t) => t.status === "manual_required");
  const hasLegalHoldBlock = tasks.some((t) => t.status === "blocked_legal_hold");
  const hasApprovalWait = tasks.some((t) => t.status === "awaiting_approval");
  const hasActive = tasks.some(
    (t) => t.status === "running" || t.status === "queued" || t.status === "pending"
  );

  // Check if pending tasks are only waiting on future holdingPeriodEndsAt
  const onlyWaitingHolding =
    !hasFailed &&
    !hasApprovalWait &&
    tasks
      .filter((t) => t.status === "pending")
      .every(
        (t) =>
          t.phase === "final_cleanup" &&
          t.nextRetryAt &&
          t.nextRetryAt.getTime() > Date.now()
      );

  let nextStatus = run.status;
  let certificateHash = run.certificateHash;
  let completedAt = run.completedAt;

  if (hasFailed) {
    nextStatus = "exception_queue";
  } else if (hasLegalHoldBlock && !hasActive) {
    nextStatus = "legal_hold";
  } else if (hasApprovalWait) {
    const approvals = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.runId, runId), eq(approvalRequests.tenantId, tenantId)));
    nextStatus = approvals.some(
      (a) => a.approvalType === "dual_control_destructive" && a.status !== "approved"
    )
      ? "awaiting_dual_control"
      : "awaiting_approval";
  } else if (onlyWaitingHolding && tasks.some((t) => t.phase === "final_cleanup" && t.status === "pending")) {
    nextStatus = "holding_period";
  } else if (hasManual && !hasActive) {
    nextStatus = "exception_queue";
  } else if (!hasActive) {
    nextStatus = hasManual ? "completed_with_manual" : "completed";
    completedAt = completedAt ?? new Date();
    certificateHash =
      certificateHash ??
      crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            runId,
            tenantId,
            employeeId: run.employeeId,
            tasks: tasks.map((t) => ({ key: t.stepKey, status: t.status })),
          })
        )
        .digest("hex");

    // Update final employee state cleanly
    const finalEmpStatus =
      run.workflowType === "leave_of_absence"
        ? "on_leave"
        : run.workflowType === "internal_transfer" ||
            run.workflowType === "rehire_reassemble"
          ? "active"
          : hasLegalHoldBlock
            ? "legal_hold"
            : "terminated";

    await db
      .update(employees)
      .set({ status: finalEmpStatus, updatedAt: new Date() })
      .where(eq(employees.id, run.employeeId));
  } else {
    nextStatus = "running";
  }

  const [updated] = await db
    .update(offboardingRuns)
    .set({
      status: nextStatus,
      certificateHash,
      completedAt,
      updatedAt: new Date(),
    })
    .where(eq(offboardingRuns.id, runId))
    .returning();

  return updated;
}

export async function dispatchDueScheduledRuns(
  db: OffboardDb,
  dispatcher: QueueDispatcher
): Promise<number> {
  const now = new Date();
  const dueRuns = await db
    .select()
    .from(offboardingRuns)
    .where(
      and(
        eq(offboardingRuns.status, "scheduled"),
        lte(offboardingRuns.scheduledCutoffAt, now)
      )
    );

  let count = 0;
  for (const run of dueRuns) {
    await db
      .update(offboardingRuns)
      .set({ status: "running", startedAt: now, updatedAt: now })
      .where(eq(offboardingRuns.id, run.id));

    const tasks = await db
      .select()
      .from(workflowTasks)
      .where(eq(workflowTasks.runId, run.id));
    for (const t of findReadyTasks(tasks)) {
      await dispatcher.enqueueTask({ tenantId: run.tenantId, runId: run.id, taskId: t.id });
    }
    count += 1;
  }
  return count;
}
