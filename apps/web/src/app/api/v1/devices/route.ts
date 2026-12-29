import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { devices, employees, getDb } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "devices:read");
    const db = getDb();
    const [devRows, emps] = await Promise.all([
      db
        .select()
        .from(devices)
        .where(eq(devices.tenantId, ctx.activeTenantId))
        .orderBy(desc(devices.updatedAt)),
      db.select().from(employees).where(eq(employees.tenantId, ctx.activeTenantId)),
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));
    return NextResponse.json({
      devices: devRows.map((d) => ({
        ...d,
        wipePinEncrypted: undefined,
        employee: d.employeeId ? empMap.get(d.employeeId) ?? null : null,
      })),
    });
  } catch (err) {
    return jsonError(err);
  }
}
