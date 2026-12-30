import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@exitseal/db";
import { recoverStuckLeasesAndTimers } from "@exitseal/workflow";
import { getQueueDispatcher } from "@/lib/server-context";

/**
 * Optional cron tick endpoint for shared Node.js hosting environments
 * where background processes may sleep between HTTP requests.
 */
export async function POST(req: NextRequest) {
  const expected = process.env.EXITSEAL_CRON_SECRET ?? "";
  if (!expected || expected.length < 16) {
    return NextResponse.json(
      { error: "EXITSEAL_CRON_SECRET is not configured" },
      { status: 503 }
    );
  }

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : req.headers.get("x-cron-secret")?.trim() ?? "";

  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await recoverStuckLeasesAndTimers(
    getDb(),
    getQueueDispatcher()
  );
  return NextResponse.json({ ok: true, ...result });
}
