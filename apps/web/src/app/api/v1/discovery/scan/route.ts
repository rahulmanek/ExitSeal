import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { runShadowDiscoveryScan } from "@exitseal/workflow";
import { jsonError, requireAuthorized } from "@/lib/server-context";

const ScanSchema = z.object({ employeeId: z.string().uuid().optional() }).optional();

export async function POST(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "discovery:scan");
    const raw = await req.text();
    const body = raw ? ScanSchema.parse(JSON.parse(raw)) : undefined;
    const result = await runShadowDiscoveryScan(getDb(), ctx, body?.employeeId);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
