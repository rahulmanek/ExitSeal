import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  appendAuditLog,
  employeeAccessSnapshots,
  employees,
  getDb,
  legalHolds,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "employees:read");
    const db = getDb();
    const tid = ctx.activeTenantId;

    const [rows, holds, snapshots] = await Promise.all([
      db
        .select()
        .from(employees)
        .where(eq(employees.tenantId, tid))
        .orderBy(desc(employees.updatedAt)),
      db.select().from(legalHolds).where(eq(legalHolds.tenantId, tid)),
      db.select().from(employeeAccessSnapshots).where(eq(employeeAccessSnapshots.tenantId, tid)),
    ]);

    const enriched = rows.map((emp) => ({
      ...emp,
      hasActiveLegalHold: holds.some(
        (h) => h.employeeId === emp.id && h.status === "active"
      ),
      snapshotCount: snapshots.filter((s) => s.employeeId === emp.id).length,
    }));

    return NextResponse.json({ employees: enriched });
  } catch (err) {
    return jsonError(err);
  }
}

const CreateEmployeeSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2),
  employeeNumber: z.string().optional(),
  department: z.string().default("Engineering"),
  title: z.string().default("Staff Engineer"),
  employmentType: z
    .enum(["full_time", "contractor", "temp", "intern"])
    .default("full_time"),
  managerEmail: z.string().email().optional(),
  managerName: z.string().optional(),
  timezone: z.string().default("UTC"),
  isPrivileged: z.boolean().default(false),
  isFirstUserOrOwner: z.boolean().default(false),
  externalIdentities: z
    .record(
      z.object({
        externalId: z.string().optional(),
        username: z.string().optional(),
        status: z.string().optional(),
        roles: z.array(z.string()).optional(),
        managedByIdp: z.boolean().optional(),
      })
    )
    .optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "employees:write");
    const body = CreateEmployeeSchema.parse(await req.json());
    const db = getDb();

    const [created] = await db
      .insert(employees)
      .values({
        tenantId: ctx.activeTenantId,
        email: body.email.trim().toLowerCase(),
        fullName: body.fullName.trim(),
        employeeNumber: body.employeeNumber ?? null,
        department: body.department,
        title: body.title,
        employmentType: body.employmentType,
        managerEmail: body.managerEmail ?? null,
        managerName: body.managerName ?? null,
        timezone: body.timezone,
        isPrivileged: body.isPrivileged,
        isFirstUserOrOwner: body.isFirstUserOrOwner,
        externalIdentities: body.externalIdentities ?? {},
        riskLevel: body.isPrivileged || body.isFirstUserOrOwner ? "high" : "low",
      })
      .returning();

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "employee.created",
      objectType: "employee",
      objectId: created!.id,
      ipAddress: ctx.ipAddress,
      metadata: { email: created!.email, isPrivileged: created!.isPrivileged },
    });

    return NextResponse.json({ employee: created }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
