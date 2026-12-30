import { NextResponse, type NextRequest } from "next/server";
import { desc, eq, inArray, sql } from "drizzle-orm";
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
      empAgg,
      runAgg,
      taskAgg,
      approvalAgg,
      assetAgg,
      deviceAgg,
      holdAgg,
      intAgg,
      residualAgg,
      recentRunsRaw,
      recentAudits,
    ] = await Promise.all([
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(employees)
        .where(eq(employees.tenantId, tid)),
      db
        .select({
          active: sql<number>`count(*) filter (where ${offboardingRuns.status} in ('running','scheduled','awaiting_approval','awaiting_dual_control','holding_period'))::int`,
          completedTotal: sql<number>`count(*) filter (where ${offboardingRuns.status} in ('completed','completed_with_manual'))::int`,
          completedClean: sql<number>`count(*) filter (where ${offboardingRuns.status} = 'completed')::int`,
        })
        .from(offboardingRuns)
        .where(eq(offboardingRuns.tenantId, tid)),
      db
        .select({
          exceptions: sql<number>`count(*) filter (where ${workflowTasks.status} in ('manual_required','failed'))::int`,
        })
        .from(workflowTasks)
        .where(eq(workflowTasks.tenantId, tid)),
      db
        .select({
          pending: sql<number>`count(*) filter (where ${approvalRequests.status} in ('pending','partially_approved'))::int`,
        })
        .from(approvalRequests)
        .where(eq(approvalRequests.tenantId, tid)),
      db
        .select({
          active: sql<number>`count(*) filter (where ${discoveredAssets.status} in ('active','rotation_required'))::int`,
        })
        .from(discoveredAssets)
        .where(eq(discoveredAssets.tenantId, tid)),
      db
        .select({
          pendingReturn: sql<number>`count(*) filter (where ${devices.returnStatus} not in ('returned_verified','exempt'))::int`,
        })
        .from(devices)
        .where(eq(devices.tenantId, tid)),
      db
        .select({
          active: sql<number>`count(*) filter (where ${legalHolds.status} = 'active')::int`,
        })
        .from(legalHolds)
        .where(eq(legalHolds.tenantId, tid)),
      db
        .select({
          configured: sql<number>`count(*) filter (where ${integrations.enabled} = true)::int`,
          total: sql<number>`count(*)::int`,
        })
        .from(integrations)
        .where(eq(integrations.tenantId, tid)),
      db
        .select({
          total: sql<number>`count(*)::int`,
          missed: sql<number>`count(*) filter (where ${residualAccessChecks.overallStatus} = 'findings_detected')::int`,
        })
        .from(residualAccessChecks)
        .where(eq(residualAccessChecks.tenantId, tid)),
      db
        .select()
        .from(offboardingRuns)
        .where(eq(offboardingRuns.tenantId, tid))
        .orderBy(desc(offboardingRuns.createdAt))
        .limit(8),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tid))
        .orderBy(desc(auditLogs.sequenceNum))
        .limit(12),
    ]);

    const recentEmpIds = Array.from(new Set(recentRunsRaw.map((r) => r.employeeId)));
    const recentEmps =
      recentEmpIds.length > 0
        ? await db
            .select()
            .from(employees)
            .where(inArray(employees.id, recentEmpIds))
        : [];
    const empMap = new Map(recentEmps.map((e) => [e.id, e]));

    const recentRuns = recentRunsRaw.map((r) => ({
      ...r,
      employee: empMap.get(r.employeeId) ?? null,
      tasks: [],
      approvals: [],
      residualChecks: [],
    }));

    const completedTotal = runAgg[0]?.completedTotal ?? 0;
    const completedClean = runAgg[0]?.completedClean ?? 0;
    const totalResiduals = residualAgg[0]?.total ?? 0;
    const missedAccessCount = residualAgg[0]?.missed ?? 0;

    return NextResponse.json({
      metrics: {
        totalEmployees: empAgg[0]?.total ?? 0,
        activeRuns: runAgg[0]?.active ?? 0,
        exceptionQueueCount: taskAgg[0]?.exceptions ?? 0,
        pendingApprovalsCount: approvalAgg[0]?.pending ?? 0,
        activeShadowAndOAuthCount: assetAgg[0]?.active ?? 0,
        devicesPendingReturn: deviceAgg[0]?.pendingReturn ?? 0,
        activeLegalHolds: holdAgg[0]?.active ?? 0,
        configuredConnectors: intAgg[0]?.configured ?? 0,
        totalCatalogConnectors: intAgg[0]?.total ?? 0,
        cleanCompletionRate:
          completedTotal > 0 ? Math.round((completedClean / completedTotal) * 100) : 100,
        missedAccessRate:
          totalResiduals > 0 ? Math.round((missedAccessCount / totalResiduals) * 100) : 0,
      },
      recentRuns,
      recentAudits,
    });
  } catch (err) {
    return jsonError(err);
  }
}
