import { NextResponse, type NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { appendAuditLog, getDb, workflowPolicies } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
    const policies = await getDb()
      .select()
      .from(workflowPolicies)
      .where(eq(workflowPolicies.tenantId, ctx.activeTenantId))
      .orderBy(asc(workflowPolicies.workflowType));
    return NextResponse.json({ policies });
  } catch (err) {
    return jsonError(err);
  }
}

const PolicySchema = z.object({
  name: z.string().min(2),
  workflowType: z.enum([
    "planned_resignation",
    "immediate_termination",
    "contractor_expiration",
    "internal_transfer",
    "leave_of_absence",
    "rehire_reassemble",
    "legal_hold_freeze",
  ]),
  stepsConfig: z.object({
    cutoffLocalTime: z.string().default("09:00"),
    holdingPeriodDays: z.number().int().min(0).max(365).default(30),
    requireManagerApproval: z.boolean().default(true),
    requireDualControlForDelete: z.boolean().default(true),
    requireHrVerification: z.boolean().default(false),
    enabledConnectors: z.array(z.string()).default([]),
    autoWipeDevices: z.boolean().default(false),
    autoExportLegalHold: z.boolean().default(true),
  }),
});

export async function POST(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "security:manage");
    const body = PolicySchema.parse(await req.json());
    const db = getDb();

    const [created] = await db
      .insert(workflowPolicies)
      .values({
        tenantId: ctx.activeTenantId,
        name: body.name,
        workflowType: body.workflowType,
        isDefault: false,
        stepsConfig: body.stepsConfig,
      })
      .returning();

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "policy.created",
      objectType: "workflow_policy",
      objectId: created!.id,
      ipAddress: ctx.ipAddress,
      metadata: { name: body.name, workflowType: body.workflowType },
    });

    return NextResponse.json({ policy: created }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
