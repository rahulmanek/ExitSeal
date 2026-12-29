import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb, verifySessionMfaChallenge } from "@exitseal/db";
import { jsonError, resolveAuthContext } from "@/lib/server-context";

const VerifySchema = z.object({ code: z.string().min(4) });

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveAuthContext(req);
    const body = VerifySchema.parse(await req.json());
    const result = await verifySessionMfaChallenge(getDb(), ctx, body.code);
    return NextResponse.json({ ok: true, method: result.method });
  } catch (err) {
    return jsonError(err);
  }
}
