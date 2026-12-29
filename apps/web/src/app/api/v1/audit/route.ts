import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { auditLogs, getDb } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "audit:read");
    const limit = Math.min(200, Number(req.nextUrl.searchParams.get("limit") ?? 100));
    const logs = await getDb()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, ctx.activeTenantId))
      .orderBy(desc(auditLogs.sequenceNum))
      .limit(limit);
    return NextResponse.json({ auditLogs: logs });
  } catch (err) {
    return jsonError(err);
  }
}
