import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { discoveredAssets, employees, getDb } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "discovery:read");
    const db = getDb();
    const [assets, emps] = await Promise.all([
      db
        .select()
        .from(discoveredAssets)
        .where(eq(discoveredAssets.tenantId, ctx.activeTenantId))
        .orderBy(desc(discoveredAssets.discoveredAt)),
      db.select().from(employees).where(eq(employees.tenantId, ctx.activeTenantId)),
    ]);

    const empMap = new Map(emps.map((e) => [e.id, e]));
    return NextResponse.json({
      assets: assets.map((a) => ({
        ...a,
        employee: a.employeeId ? empMap.get(a.employeeId) ?? null : null,
      })),
    });
  } catch (err) {
    return jsonError(err);
  }
}
