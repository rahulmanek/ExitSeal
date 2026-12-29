import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import {
  appendAuditLog,
  approvalRequests,
  auditLogs,
  employees,
  getDb,
  offboardingRuns,
  residualAccessChecks,
  workflowTasks,
} from "@exitseal/db";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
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
      return NextResponse.json({ error: "Offboarding run not found" }, { status: 404 });
    }

    const [emp, tasks, approvals, residuals, audits] = await Promise.all([
      db.select().from(employees).where(eq(employees.id, run.employeeId)).limit(1),
      db.select().from(workflowTasks).where(eq(workflowTasks.runId, run.id)),
      db.select().from(approvalRequests).where(eq(approvalRequests.runId, run.id)),
      db.select().from(residualAccessChecks).where(eq(residualAccessChecks.runId, run.id)),
      db.select().from(auditLogs).where(eq(auditLogs.runId, run.id)),
    ]);

    return NextResponse.json({
      run,
      employee: emp[0] ?? null,
      tasks,
      approvals,
      residualChecks: residuals,
      auditEvents: audits,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "runs:cancel");
    const { id: rawId } = await context.params;
    const id = assertUuidParam(rawId, "runId");
    const db = getDb();

    const [updated] = await db
      .update(offboardingRuns)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(
        and(eq(offboardingRuns.id, id), eq(offboardingRuns.tenantId, ctx.activeTenantId))
      )
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      runId: updated.id,
      actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "workflow.run_cancelled",
      objectType: "offboarding_run",
      objectId: updated.id,
      ipAddress: ctx.ipAddress,
    });

    return NextResponse.json({ run: updated });
  } catch (err) {
    return jsonError(err);
  }
}
