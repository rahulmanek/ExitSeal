import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import {
  approvalRequests,
  auditLogs,
  devices,
  discoveredAssets,
  employees,
  getDb,
  integrations,
  legalHolds,
  offboardingRuns,
  residualAccessChecks,
  workflowTasks,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
    const db = getDb();
    const tid = ctx.activeTenantId;

    const [
      empRows,
      runRows,
      taskRows,
      approvalRows,
      assetRows,
      deviceRows,
      holdRows,
      intRows,
      residualRows,
      recentAudits,
    ] = await Promise.all([
      db.select().from(employees).where(eq(employees.tenantId, tid)),
      db
        .select()
        .from(offboardingRuns)
        .where(eq(offboardingRuns.tenantId, tid))
        .orderBy(desc(offboardingRuns.createdAt)),
      db.select().from(workflowTasks).where(eq(workflowTasks.tenantId, tid)),
      db.select().from(approvalRequests).where(eq(approvalRequests.tenantId, tid)),
      db.select().from(discoveredAssets).where(eq(discoveredAssets.tenantId, tid)),
      db.select().from(devices).where(eq(devices.tenantId, tid)),
      db.select().from(legalHolds).where(eq(legalHolds.tenantId, tid)),
      db.select().from(integrations).where(eq(integrations.tenantId, tid)),
      db.select().from(residualAccessChecks).where(eq(residualAccessChecks.tenantId, tid)),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tid))
        .orderBy(desc(auditLogs.sequenceNum))
        .limit(12),
    ]);

    const completedRuns = runRows.filter(
      (r) => r.status === "completed" || r.status === "completed_with_manual"
    );
    const cleanCompletionRate =
      completedRuns.length > 0
        ? Math.round(
            (runRows.filter((r) => r.status === "completed").length /
              completedRuns.length) *
              100
          )
        : 100;

    const missedAccessCount = residualRows.filter(
      (r) => r.overallStatus === "findings_detected"
    ).length;

    return NextResponse.json({
      metrics: {
        totalEmployees: empRows.length,
        activeRuns: runRows.filter((r) =>
          ["running", "scheduled", "awaiting_approval", "awaiting_dual_control", "holding_period"].includes(
            r.status
          )
        ).length,
        exceptionQueueCount: taskRows.filter(
          (t) => t.status === "manual_required" || t.status === "failed"
        ).length,
        pendingApprovalsCount: approvalRows.filter(
          (a) => a.status === "pending" || a.status === "partially_approved"
        ).length,
        activeShadowAndOAuthCount: assetRows.filter(
          (a) => a.status === "active" || a.status === "rotation_required"
        ).length,
        devicesPendingReturn: deviceRows.filter(
          (d) => d.returnStatus !== "returned_verified" && d.returnStatus !== "exempt"
        ).length,
        activeLegalHolds: holdRows.filter((h) => h.status === "active").length,
        configuredConnectors: intRows.filter((i) => i.enabled).length,
        totalCatalogConnectors: intRows.length,
        cleanCompletionRate,
        missedAccessRate:
          residualRows.length > 0
            ? Math.round((missedAccessCount / residualRows.length) * 100)
            : 0,
      },
      recentRuns: runRows.slice(0, 8),
      recentAudits,
    });
  } catch (err) {
    return jsonError(err);
  }
}
