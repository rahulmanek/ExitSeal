import { NextResponse, type NextRequest } from "next/server";
import { getDb, verifyTenantAuditLedger } from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "audit:verify");
    const verification = await verifyTenantAuditLedger(getDb(), ctx.activeTenantId);
    return NextResponse.json(verification);
  } catch (err) {
    return jsonError(err);
  }
}
