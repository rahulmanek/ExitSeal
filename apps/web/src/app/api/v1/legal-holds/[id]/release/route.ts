import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { releaseLegalHold } from "@exitseal/workflow";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

const ReleaseSchema = z.object({ releaseReason: z.string().min(3) });

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "legal_hold:manage");
    const { id } = await context.params;
    const body = ReleaseSchema.parse(await req.json());
    const updated = await releaseLegalHold(getDb(), ctx, {
      holdId: assertUuidParam(id, "holdId"),
      releaseReason: body.releaseReason,
    });
    return NextResponse.json({ legalHold: updated });
  } catch (err) {
    return jsonError(err);
  }
}
