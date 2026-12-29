import { NextResponse, type NextRequest } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import {
  approvalRequests,
  auditLogs,
  employees,
  getDb,
  offboardingRuns,
  residualAccessChecks,
  tenants,
  verifyTenantAuditLedger,
  workflowTasks,
} from "@exitseal/db";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "audit:export");
    const { id: rawId } = await context.params;
    const id = assertUuidParam(rawId, "runId");
    const db = getDb();

    const [run] = await db
      .select()
      .from(offboardingRuns)
      .where(
        and(eq(offboardingRuns.id, id), eq(offboardingRuns.tenantId, ctx.activeTenantId))
      )
      .limit(1);

    if (!run) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }

    const [tenant, emp, tasks, approvals, residuals, runAudits, ledgerIntegrity] =
      await Promise.all([
        db.select().from(tenants).where(eq(tenants.id, ctx.activeTenantId)).limit(1),
        db.select().from(employees).where(eq(employees.id, run.employeeId)).limit(1),
        db.select().from(workflowTasks).where(eq(workflowTasks.runId, run.id)),
        db.select().from(approvalRequests).where(eq(approvalRequests.runId, run.id)),
        db.select().from(residualAccessChecks).where(eq(residualAccessChecks.runId, run.id)),
        db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.runId, run.id))
          .orderBy(asc(auditLogs.sequenceNum)),
        verifyTenantAuditLedger(db, ctx.activeTenantId),
      ]);

    const certificate = {
      certificateType: "ExitSeal SOC2-Ready Compliance Completion Certificate",
      generatedAt: new Date().toISOString(),
      tenant: {
        id: tenant[0]?.id,
        name: tenant[0]?.name,
        dataRegion: tenant[0]?.dataRegion,
      },
      offboardingRun: {
        id: run.id,
        workflowType: run.workflowType,
        status: run.status,
        triggerSource: run.triggerSource,
        hrVerified: run.hrVerified,
        breakGlassUsed: run.breakGlassUsed,
        riskScore: run.riskScore,
        riskFactors: run.riskFactors,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        certificateHash: run.certificateHash,
      },
      subject: emp[0]
        ? {
            id: emp[0].id,
            email: emp[0].email,
            fullName: emp[0].fullName,
            department: emp[0].department,
            timezone: emp[0].timezone,
          }
        : null,
      stepsExecuted: tasks.map((t) => ({
        stepKey: t.stepKey,
        name: t.name,
        provider: t.connectorProvider,
        status: t.status,
        completedAt: t.completedAt,
        remediationNote: t.remediationNote,
      })),
      approvals: approvals.map((a) => ({
        title: a.title,
        requiredApprovals: a.requiredApprovals,
        status: a.status,
        decisions: a.approvals,
      })),
      residualAccessScans: residuals,
      ledgerIntegrity: {
        chainVerified: ledgerIntegrity.valid,
        checkedCount: ledgerIntegrity.checkedCount,
        latestHash: ledgerIntegrity.latestHash,
      },
      signedAuditEntries: runAudits.map((a) => ({
        sequenceNum: a.sequenceNum,
        action: a.action,
        actorLabel: a.actorLabel,
        createdAtIso: a.createdAtIso,
        payloadHash: a.payloadHash,
        hmacSignature: a.hmacSignature,
      })),
    };

    return NextResponse.json(certificate);
  } catch (err) {
    return jsonError(err);
  }
}
