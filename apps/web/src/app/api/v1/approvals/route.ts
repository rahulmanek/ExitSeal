import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { approvalRequests, getDb } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
    const approvals = await getDb()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.tenantId, ctx.activeTenantId))
      .orderBy(desc(approvalRequests.createdAt));
    return NextResponse.json({ approvals });
  } catch (err) {
    return jsonError(err);
  }
}
