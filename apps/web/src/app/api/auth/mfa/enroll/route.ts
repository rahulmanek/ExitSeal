import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  beginTotpEnrollment,
  confirmTotpEnrollment,
  getDb,
} from "@exitseal/db";
import { jsonError, resolveAuthContext } from "@/lib/server-context";

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveAuthContext(req);
    const result = await beginTotpEnrollment(getDb(), ctx);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}

const ConfirmSchema = z.object({ code: z.string().min(6) });

export async function PUT(req: NextRequest) {
  try {
    const ctx = await resolveAuthContext(req);
    const body = ConfirmSchema.parse(await req.json());
    const result = await confirmTotpEnrollment(getDb(), ctx, body.code);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
