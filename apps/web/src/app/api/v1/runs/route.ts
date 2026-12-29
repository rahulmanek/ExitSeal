import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  approvalRequests,
  employees,
  getDb,
  offboardingRuns,
  residualAccessChecks,
  workflowTasks,
} from "@exitseal/db";
import { initiateLifecycleRun } from "@exitseal/workflow";
import {
  getQueueDispatcher,
  jsonError,
  requireAuthorized,
} from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
    const db = getDb();
    const tid = ctx.activeTenantId;

    const [runs, emps, tasks, approvals, residuals] = await Promise.all([
      db
        .select()
        .from(offboardingRuns)
        .where(eq(offboardingRuns.tenantId, tid))
        .orderBy(desc(offboardingRuns.createdAt)),
      db.select().from(employees).where(eq(employees.tenantId, tid)),
      db.select().from(workflowTasks).where(eq(workflowTasks.tenantId, tid)),
      db.select().from(approvalRequests).where(eq(approvalRequests.tenantId, tid)),
      db.select().from(residualAccessChecks).where(eq(residualAccessChecks.tenantId, tid)),
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));

    const enriched = runs.map((r) => ({
      ...r,
      employee: empMap.get(r.employeeId) ?? null,
      tasks: tasks.filter((t) => t.runId === r.id),
      approvals: approvals.filter((a) => a.runId === r.id),
      residualChecks: residuals.filter((c) => c.runId === r.id),
    }));

    return NextResponse.json({ runs: enriched });
  } catch (err) {
    return jsonError(err);
  }
}

const InitiateSchema = z.object({
  employeeId: z.string().uuid(),
  workflowType: z.enum([
    "planned_resignation",
    "immediate_termination",
    "contractor_expiration",
    "internal_transfer",
    "leave_of_absence",
    "rehire_reassemble",
    "legal_hold_freeze",
  ]),
  idempotencyKey: z.string().optional(),
  triggerSource: z.string().optional(),
  delegateEmail: z.string().email().optional(),
  scheduledDateIso: z.string().optional(),
  cutoffLocalTime: z.string().optional(),
  holdingPeriodDays: z.number().int().min(0).max(365).optional(),
  resumeAtIso: z.string().optional(),
  autoWipeDevices: z.boolean().optional(),
  breakGlassUsed: z.boolean().optional(),
  breakGlassJustification: z.string().optional(),
  moverPayload: z
    .object({
      previousDepartment: z.string().optional(),
      newDepartment: z.string().optional(),
      previousTitle: z.string().optional(),
      newTitle: z.string().optional(),
      removeGroups: z.array(z.string()).optional(),
      addGroups: z.array(z.string()).optional(),
      removeChannels: z.array(z.string()).optional(),
      addChannels: z.array(z.string()).optional(),
    })
    .optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:initiate");
    const body = InitiateSchema.parse(await req.json());
    const db = getDb();
    const dispatcher = getQueueDispatcher();

    const result = await initiateLifecycleRun(db, {
      tenantId: ctx.activeTenantId,
      actor: {
        actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        ipAddress: ctx.ipAddress,
        authCtx: ctx,
      },
      input: body,
      dispatcher,
    });

    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return jsonError(err);
  }
}
