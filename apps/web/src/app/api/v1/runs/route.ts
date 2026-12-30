import { NextResponse, type NextRequest } from "next/server";
import { desc, eq, inArray } from "drizzle-orm";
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
    const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(1, limitParam), 200)
      : 50;

    const runs = await db
      .select()
      .from(offboardingRuns)
      .where(eq(offboardingRuns.tenantId, tid))
      .orderBy(desc(offboardingRuns.createdAt))
      .limit(limit);

    if (runs.length === 0) {
      return NextResponse.json({ runs: [] });
    }

    const runIds = runs.map((r) => r.id);
    const empIds = Array.from(new Set(runs.map((r) => r.employeeId)));

    const [emps, tasks, approvals, residuals] = await Promise.all([
      db.select().from(employees).where(inArray(employees.id, empIds)),
      db.select().from(workflowTasks).where(inArray(workflowTasks.runId, runIds)),
      db.select().from(approvalRequests).where(inArray(approvalRequests.runId, runIds)),
      db.select().from(residualAccessChecks).where(inArray(residualAccessChecks.runId, runIds)),
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));
    const taskMap = new Map<string, typeof tasks>();
    for (const t of tasks) {
      const list = taskMap.get(t.runId) ?? [];
      list.push(t);
      taskMap.set(t.runId, list);
    }
    const approvalMap = new Map<string, typeof approvals>();
    for (const a of approvals) {
      const list = approvalMap.get(a.runId) ?? [];
      list.push(a);
      approvalMap.set(a.runId, list);
    }
    const residualMap = new Map<string, typeof residuals>();
    for (const c of residuals) {
      const list = residualMap.get(c.runId) ?? [];
      list.push(c);
      residualMap.set(c.runId, list);
    }

    const enriched = runs.map((r) => ({
      ...r,
      employee: empMap.get(r.employeeId) ?? null,
      tasks: taskMap.get(r.id) ?? [],
      approvals: approvalMap.get(r.id) ?? [],
      residualChecks: residualMap.get(r.id) ?? [],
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
