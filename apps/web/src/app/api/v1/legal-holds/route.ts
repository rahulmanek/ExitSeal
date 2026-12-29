import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { employees, getDb, legalHolds } from "@exitseal/db";
import { placeLegalHold } from "@exitseal/workflow";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "legal_hold:read");
    const db = getDb();
    const [holds, emps] = await Promise.all([
      db
        .select()
        .from(legalHolds)
        .where(eq(legalHolds.tenantId, ctx.activeTenantId))
        .orderBy(desc(legalHolds.placedAt)),
      db.select().from(employees).where(eq(employees.tenantId, ctx.activeTenantId)),
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));
    return NextResponse.json({
      legalHolds: holds.map((h) => ({
        ...h,
        employee: empMap.get(h.employeeId) ?? null,
      })),
    });
  } catch (err) {
    return jsonError(err);
  }
}

const PlaceSchema = z.object({
  employeeId: z.string().uuid(),
  caseReference: z.string().min(2),
  matterName: z.string().min(2),
  reason: z.string().min(4),
});

export async function POST(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "legal_hold:manage");
    const body = PlaceSchema.parse(await req.json());
    const hold = await placeLegalHold(getDb(), ctx, body);
    return NextResponse.json({ legalHold: hold }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
