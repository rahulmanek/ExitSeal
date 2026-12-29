import crypto from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getConnectorAdapter } from "@exitseal/connectors";
import { encryptTenantPayload } from "@exitseal/crypto";
import {
  appendAuditLog,
  approvalRequests,
  authorizeAction,
  devices,
  discoveredAssets,
  employees,
  integrations,
  legalHolds,
  offboardingRuns,
  tenants,
  unwrapTenantDek,
  workflowTasks,
  type AuthenticatedContext,
  type OffboardDb,
} from "@exitseal/db";
import {
  advanceRunInMemory,
  findReadyTasks,
  loadConnectorContext,
  recomputeRunStatus,
  type QueueDispatcher,
} from "./orchestrator";

export async function submitApprovalDecision(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: {
    approvalId: string;
    decision: "approved" | "rejected";
    comment?: string;
    channel?: "web_ui" | "slack" | "teams" | "api";
    dispatcher?: QueueDispatcher;
    advanceInMemory?: boolean;
  }
) {
  const [req] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, params.approvalId),
        eq(approvalRequests.tenantId, ctx.activeTenantId)
      )
    )
    .limit(1);

  if (!req) {
    throw new Error("Approval request not found");
  }
  if (req.status === "approved" || req.status === "rejected") {
    throw new Error(`Approval request is already ${req.status}`);
  }

  authorizeAction(
    ctx,
    req.requiredApprovals > 1 ? "runs:dual_control_approve" : "runs:approve"
  );

  // Enforce Dual-Control Independence: same Admin CANNOT cast both approvals
  if (req.approvals.some((a) => a.approverId === ctx.actorId)) {
    throw new Error(
      "Dual-control policy violation: same administrator cannot approve twice"
    );
  }

  const nextApprovals = [
    ...req.approvals,
    {
      approverId: ctx.actorId,
      approverEmail: ctx.actorEmail,
      role: ctx.role,
      decision: params.decision,
      comment: params.comment,
      channel: params.channel ?? "web_ui",
      decidedAt: new Date().toISOString(),
    },
  ];

  const nextStatus =
    params.decision === "rejected"
      ? "rejected"
      : nextApprovals.filter((a) => a.decision === "approved").length >=
          req.requiredApprovals
        ? "approved"
        : "partially_approved";

  const [updated] = await db
    .update(approvalRequests)
    .set({
      approvals: nextApprovals,
      status: nextStatus,
      updatedAt: new Date(),
    })
    .where(eq(approvalRequests.id, req.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    runId: req.runId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: `approval.${params.decision}`,
    objectType: "approval_request",
    objectId: req.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      approvalType: req.approvalType,
      approvalsCollected: nextApprovals.length,
      requiredApprovals: req.requiredApprovals,
      status: nextStatus,
      comment: params.comment ?? null,
    },
  });

  if (nextStatus === "approved" && req.taskId) {
    await db
      .update(workflowTasks)
      .set({ status: "pending", updatedAt: new Date() })
      .where(eq(workflowTasks.id, req.taskId));

    if (params.advanceInMemory) {
      await advanceRunInMemory(db, ctx.activeTenantId, req.runId);
    } else if (params.dispatcher) {
      const tasks = await db
        .select()
        .from(workflowTasks)
        .where(eq(workflowTasks.runId, req.runId));
      for (const ready of findReadyTasks(tasks)) {
        await params.dispatcher.enqueueTask({
          tenantId: ctx.activeTenantId,
          runId: req.runId,
          taskId: ready.id,
        });
      }
    }
  } else if (nextStatus === "rejected") {
    if (req.taskId) {
      await db
        .update(workflowTasks)
        .set({
          status: "failed",
          errorMessage: `Approval rejected by ${ctx.actorEmail}: ${params.comment ?? "no comment"}`,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(workflowTasks.id, req.taskId));
    }
    await recomputeRunStatus(db, ctx.activeTenantId, req.runId);
  }

  return updated!;
}

export async function remediateManualTask(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: {
    taskId: string;
    resolution: "mark_resolved" | "retry_automated" | "skip";
    remediationNote: string;
    dispatcher?: QueueDispatcher;
    advanceInMemory?: boolean;
  }
) {
  authorizeAction(ctx, "runs:remediate");
  const [task] = await db
    .select()
    .from(workflowTasks)
    .where(
      and(
        eq(workflowTasks.id, params.taskId),
        eq(workflowTasks.tenantId, ctx.activeTenantId)
      )
    )
    .limit(1);

  if (!task) throw new Error("Workflow task not found");

  const nextStatus =
    params.resolution === "mark_resolved"
      ? "succeeded"
      : params.resolution === "skip"
        ? "skipped"
        : "pending";

  const [updated] = await db
    .update(workflowTasks)
    .set({
      status: nextStatus,
      remediationNote: params.remediationNote,
      remediatedById: ctx.actorId,
      errorMessage: null,
      nextRetryAt: null,
      completedAt: nextStatus === "pending" ? null : new Date(),
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, task.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    runId: task.runId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: `workflow.task_${params.resolution}`,
    objectType: "workflow_task",
    objectId: task.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      stepKey: task.stepKey,
      remediationNote: params.remediationNote,
    },
  });

  if (params.advanceInMemory) {
    await advanceRunInMemory(db, ctx.activeTenantId, task.runId);
  } else if (params.dispatcher) {
    const all = await db
      .select()
      .from(workflowTasks)
      .where(eq(workflowTasks.runId, task.runId));
    for (const ready of findReadyTasks(all)) {
      await params.dispatcher.enqueueTask({
        tenantId: ctx.activeTenantId,
        runId: task.runId,
        taskId: ready.id,
      });
    }
  }
  await recomputeRunStatus(db, ctx.activeTenantId, task.runId);
  return updated!;
}

export async function runShadowDiscoveryScan(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  employeeId?: string
) {
  authorizeAction(ctx, "discovery:scan");

  const targetEmployees = employeeId
    ? await db
        .select()
        .from(employees)
        .where(
          and(
            eq(employees.id, employeeId),
            eq(employees.tenantId, ctx.activeTenantId)
          )
        )
    : await db
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.activeTenantId));

  const configuredInts = await db
    .select()
    .from(integrations)
    .where(
      and(
        eq(integrations.tenantId, ctx.activeTenantId),
        eq(integrations.enabled, true)
      )
    );

  let newFindings = 0;
  for (const emp of targetEmployees) {
    for (const integration of configuredInts) {
      const adapter = getConnectorAdapter(integration.provider);
      if (!adapter?.discoverAssets) continue;
      const connCtx = await loadConnectorContext(
        db,
        ctx.activeTenantId,
        integration.provider
      );
      if (!connCtx) continue;
      const candidates = await adapter.discoverAssets(connCtx, {
        employeeId: emp.id,
        email: emp.email,
        fullName: emp.fullName,
        externalIdentity: emp.externalIdentities[integration.provider],
      });

      const existing = await db
        .select()
        .from(discoveredAssets)
        .where(
          and(
            eq(discoveredAssets.tenantId, ctx.activeTenantId),
            eq(discoveredAssets.employeeId, emp.id),
            eq(discoveredAssets.sourceProvider, integration.provider)
          )
        );

      for (const c of candidates) {
        const dup = existing.find(
          (e) =>
            e.externalRef === (c.externalRef ?? null) && e.appName === c.appName
        );
        if (dup) continue;
        await db.insert(discoveredAssets).values({
          tenantId: ctx.activeTenantId,
          employeeId: emp.id,
          assetType: c.assetType,
          appName: c.appName,
          sourceProvider: c.sourceProvider,
          externalRef: c.externalRef ?? null,
          scopesOrPermissions: c.scopesOrPermissions,
          riskSeverity: c.riskSeverity,
          status: "active",
          ownerShiftTarget: c.ownerShiftTarget ?? null,
          metadata: c.metadata ?? {},
        });
        newFindings += 1;
      }
    }
  }

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: "discovery.shadow_saas_scanned",
    objectType: "tenant",
    objectId: ctx.activeTenantId,
    ipAddress: ctx.ipAddress,
    metadata: {
      employeesScanned: targetEmployees.length,
      connectorsQueried: configuredInts.length,
      newFindings,
    },
  });

  return {
    employeesScanned: targetEmployees.length,
    connectorsQueried: configuredInts.length,
    newFindings,
  };
}

export async function resolveDiscoveredAsset(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: {
    assetId: string;
    action: "revoke_oauth" | "transfer_to_service_account" | "mark_rotated" | "dismiss";
    serviceAccountTarget?: string;
  }
) {
  authorizeAction(ctx, "discovery:revoke");
  const [asset] = await db
    .select()
    .from(discoveredAssets)
    .where(
      and(
        eq(discoveredAssets.id, params.assetId),
        eq(discoveredAssets.tenantId, ctx.activeTenantId)
      )
    )
    .limit(1);
  if (!asset) throw new Error("Discovered asset not found");

  if (params.action === "revoke_oauth" && asset.employeeId) {
    const [emp] = await db
      .select()
      .from(employees)
      .where(eq(employees.id, asset.employeeId))
      .limit(1);
    const adapter = getConnectorAdapter(asset.sourceProvider);
    const connCtx = await loadConnectorContext(
      db,
      ctx.activeTenantId,
      asset.sourceProvider
    );
    if (adapter && connCtx && emp) {
      await adapter.executeAction(connCtx, "revoke_oauth", {
        employeeId: emp.id,
        email: emp.email,
        fullName: emp.fullName,
        externalIdentity: emp.externalIdentities[asset.sourceProvider],
      });
    }
  }

  const nextStatus =
    params.action === "revoke_oauth"
      ? "revoked"
      : params.action === "transfer_to_service_account"
        ? "transferred_to_service_account"
        : params.action === "mark_rotated"
          ? "rotated"
          : "dismissed";

  const [updated] = await db
    .update(discoveredAssets)
    .set({
      status: nextStatus,
      ownerShiftTarget: params.serviceAccountTarget ?? asset.ownerShiftTarget,
      resolvedAt: new Date(),
    })
    .where(eq(discoveredAssets.id, asset.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: `discovery.asset_${nextStatus}`,
    objectType: "discovered_asset",
    objectId: asset.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      appName: asset.appName,
      assetType: asset.assetType,
      serviceAccountTarget: params.serviceAccountTarget ?? null,
    },
  });

  return updated!;
}

export async function executeDeviceCommand(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: { deviceId: string; command: "lock" | "wipe" }
) {
  authorizeAction(ctx, "devices:lock_wipe");
  const [dev] = await db
    .select()
    .from(devices)
    .where(
      and(eq(devices.id, params.deviceId), eq(devices.tenantId, ctx.activeTenantId))
    )
    .limit(1);
  if (!dev) throw new Error("Device not found");

  if (dev.mdmProvider === "manual") {
    throw new Error(
      "Device is not enrolled in Intune or Jamf Pro MDM; track manual recovery only"
    );
  }

  const adapter = getConnectorAdapter(dev.mdmProvider);
  const connCtx = await loadConnectorContext(db, ctx.activeTenantId, dev.mdmProvider);
  if (!adapter || !connCtx) {
    throw new Error(`MDM connector ${dev.mdmProvider} is not enabled/configured`);
  }

  const pin = String(crypto.randomInt(100000, 999999));
  const outcome = await adapter.executeAction(
    connCtx,
    params.command === "wipe" ? "wipe_device" : "lock_device",
    {
      employeeId: dev.employeeId ?? dev.id,
      email: "device-owner@tenant.local",
      fullName: dev.hostname,
      deviceSerial: dev.serialNumber,
      mdmDeviceId: dev.mdmDeviceId ?? undefined,
      wipePin: pin,
    }
  );

  let nextLockState = dev.lockState;
  if (outcome.outcome === "succeeded") {
    nextLockState = params.command === "wipe" ? "wipe_requested" : "locked";
  } else if (outcome.outcome === "manual_required" && outcome.details.maaBlocked) {
    nextLockState = "maa_blocked";
  }

  const { dek, keyVersion } = await unwrapTenantDek(db, ctx.activeTenantId);
  const pinEncrypted = encryptTenantPayload(
    dek,
    ctx.activeTenantId,
    "device-wipe-pin",
    pin,
    keyVersion
  );

  const [updated] = await db
    .update(devices)
    .set({
      lockState: nextLockState,
      wipePinEncrypted: pinEncrypted,
      lastCommandId:
        outcome.outcome === "succeeded"
          ? String(outcome.details.commandUuid ?? `cmd-${Date.now()}`)
          : dev.lastCommandId,
      updatedAt: new Date(),
    })
    .where(eq(devices.id, dev.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: `device.${params.command}_${outcome.outcome}`,
    objectType: "device",
    objectId: dev.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      serialNumber: dev.serialNumber,
      mdmProvider: dev.mdmProvider,
      lockState: nextLockState,
      outcomeSummary:
        outcome.outcome === "succeeded" || outcome.outcome === "manual_required"
          ? outcome.summary
          : outcome.error,
    },
  });

  return { device: updated!, outcome };
}

export async function confirmDeviceReturn(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: {
    deviceId: string;
    returnStatus: "box_shipped" | "in_transit" | "returned_verified" | "lost_stolen";
    trackingNumber?: string;
  }
) {
  authorizeAction(ctx, "devices:return_verify");
  const [dev] = await db
    .select()
    .from(devices)
    .where(
      and(eq(devices.id, params.deviceId), eq(devices.tenantId, ctx.activeTenantId))
    )
    .limit(1);
  if (!dev) throw new Error("Device not found");

  const [updated] = await db
    .update(devices)
    .set({
      returnStatus: params.returnStatus,
      returnTrackingNumber: params.trackingNumber ?? dev.returnTrackingNumber,
      returnedVerifiedAt:
        params.returnStatus === "returned_verified" ? new Date() : dev.returnedVerifiedAt,
      returnedVerifiedById:
        params.returnStatus === "returned_verified" ? ctx.actorId : dev.returnedVerifiedById,
      updatedAt: new Date(),
    })
    .where(eq(devices.id, dev.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: `device.return_${params.returnStatus}`,
    objectType: "device",
    objectId: dev.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      serialNumber: dev.serialNumber,
      trackingNumber: params.trackingNumber ?? null,
    },
  });

  return updated!;
}

export async function placeLegalHold(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: {
    employeeId: string;
    caseReference: string;
    matterName: string;
    reason: string;
  }
) {
  authorizeAction(ctx, "legal_hold:manage");
  const [emp] = await db
    .select()
    .from(employees)
    .where(
      and(
        eq(employees.id, params.employeeId),
        eq(employees.tenantId, ctx.activeTenantId)
      )
    )
    .limit(1);
  if (!emp) throw new Error("Employee not found");

  const manifestChecksum = crypto
    .createHash("sha256")
    .update(`${ctx.activeTenantId}:${emp.email}:${params.caseReference}:${Date.now()}`)
    .digest("hex");

  const [hold] = await db
    .insert(legalHolds)
    .values({
      tenantId: ctx.activeTenantId,
      employeeId: emp.id,
      caseReference: params.caseReference,
      matterName: params.matterName,
      reason: params.reason,
      custodianEmail: emp.email,
      status: "active",
      exportManifest: {
        exportedAt: new Date().toISOString(),
        archiveLocation: `vault://${ctx.activeTenantId}/legal-holds/${params.caseReference}/${emp.id}/`,
        sha256Checksum: manifestChecksum,
        artifacts: [
          { source: "directory_snapshot", itemCount: 1, sizeBytes: 4096, sha256: manifestChecksum.slice(0, 32) },
        ],
      },
      chainOfCustody: [
        {
          timestamp: new Date().toISOString(),
          actor: ctx.actorEmail,
          action: "LEGAL_HOLD_PLACED",
          checksum: manifestChecksum,
          notes: params.reason,
        },
      ],
      placedById: ctx.actorId,
    })
    .returning();

  await db
    .update(employees)
    .set({ status: "legal_hold", updatedAt: new Date() })
    .where(eq(employees.id, emp.id));

  // Block any pending delete_account tasks on existing offboarding runs for this employee
  const empRuns = await db
    .select()
    .from(offboardingRuns)
    .where(
      and(
        eq(offboardingRuns.tenantId, ctx.activeTenantId),
        eq(offboardingRuns.employeeId, emp.id)
      )
    );
  for (const r of empRuns) {
    await db
      .update(workflowTasks)
      .set({
        status: "blocked_legal_hold",
        errorMessage: `Paused by Legal Hold ${params.caseReference}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workflowTasks.runId, r.id),
          eq(workflowTasks.actionType, "delete_account"),
          inArray(workflowTasks.status, ["pending", "queued", "awaiting_approval"])
        )
      );
    await recomputeRunStatus(db, ctx.activeTenantId, r.id);
  }

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: "legal_hold.placed",
    objectType: "legal_hold",
    objectId: hold!.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      employeeEmail: emp.email,
      caseReference: params.caseReference,
      checksum: manifestChecksum,
    },
  });

  return hold!;
}

export async function releaseLegalHold(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  params: { holdId: string; releaseReason: string }
) {
  authorizeAction(ctx, "legal_hold:manage");
  const [hold] = await db
    .select()
    .from(legalHolds)
    .where(
      and(eq(legalHolds.id, params.holdId), eq(legalHolds.tenantId, ctx.activeTenantId))
    )
    .limit(1);
  if (!hold || hold.status !== "active") {
    throw new Error("Active legal hold not found");
  }

  const nextCustody = [
    ...hold.chainOfCustody,
    {
      timestamp: new Date().toISOString(),
      actor: ctx.actorEmail,
      action: "LEGAL_HOLD_RELEASED",
      notes: params.releaseReason,
    },
  ];

  const [updated] = await db
    .update(legalHolds)
    .set({
      status: "released",
      releasedById: ctx.actorId,
      releasedAt: new Date(),
      releaseReason: params.releaseReason,
      chainOfCustody: nextCustody,
    })
    .where(eq(legalHolds.id, hold.id))
    .returning();

  // Check if any OTHER active holds remain on this employee before unblocking
  const remaining = await db
    .select()
    .from(legalHolds)
    .where(
      and(
        eq(legalHolds.tenantId, ctx.activeTenantId),
        eq(legalHolds.employeeId, hold.employeeId),
        eq(legalHolds.status, "active")
      )
    );

  if (remaining.length === 0) {
    const empRuns = await db
      .select()
      .from(offboardingRuns)
      .where(
        and(
          eq(offboardingRuns.tenantId, ctx.activeTenantId),
          eq(offboardingRuns.employeeId, hold.employeeId)
        )
      );
    for (const r of empRuns) {
      await db
        .update(workflowTasks)
        .set({
          status: "pending",
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(workflowTasks.runId, r.id),
            eq(workflowTasks.status, "blocked_legal_hold")
          )
        );
      await recomputeRunStatus(db, ctx.activeTenantId, r.id);
    }
  }

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: "legal_hold.released",
    objectType: "legal_hold",
    objectId: hold.id,
    ipAddress: ctx.ipAddress,
    metadata: {
      caseReference: hold.caseReference,
      releaseReason: params.releaseReason,
    },
  });

  return updated!;
}

/**
 * GDPR / PDPA Personal Data Purge for completed offboarded employees.
 * Strictly blocks purge if any active Legal Hold exists on the employee!
 */
export async function executeGdprEmployeePurge(
  db: OffboardDb,
  ctx: AuthenticatedContext,
  employeeId: string
) {
  authorizeAction(ctx, "security:manage");
  const [emp] = await db
    .select()
    .from(employees)
    .where(
      and(eq(employees.id, employeeId), eq(employees.tenantId, ctx.activeTenantId))
    )
    .limit(1);
  if (!emp) throw new Error("Employee not found");

  const activeHolds = await db
    .select()
    .from(legalHolds)
    .where(
      and(
        eq(legalHolds.tenantId, ctx.activeTenantId),
        eq(legalHolds.employeeId, emp.id),
        eq(legalHolds.status, "active")
      )
    );
  if (activeHolds.length > 0) {
    throw new Error(
      `GDPR purge blocked: employee is under active Legal Hold (${activeHolds[0]!.caseReference})`
    );
  }

  const anonymizedEmail = `purged-${emp.id.slice(0, 8)}@gdpr-erased.invalid`;
  const [purged] = await db
    .update(employees)
    .set({
      email: anonymizedEmail,
      fullName: "GDPR Purged Subject",
      managerEmail: null,
      managerName: null,
      hrExternalId: null,
      externalIdentities: {},
      status: "archived",
      gdprPurgedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(employees.id, emp.id))
    .returning();

  await appendAuditLog(db, {
    tenantId: ctx.activeTenantId,
    actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
    actorId: ctx.actorId,
    actorLabel: ctx.actorEmail,
    action: "gdpr.personal_data_purged",
    objectType: "employee",
    objectId: emp.id,
    ipAddress: ctx.ipAddress,
    metadata: { anonymizedEmail, legalHoldVerifiedClear: true },
  });

  return purged!;
}
