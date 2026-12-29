import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { submitApprovalDecision } from "@exitseal/workflow";
import {
  assertUuidParam,
  getQueueDispatcher,
  jsonError,
  requireAuthorized,
} from "@/lib/server-context";

const DecideSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "runs:approve");
    const { id } = await context.params;
    const body = DecideSchema.parse(await req.json());

    const updated = await submitApprovalDecision(getDb(), ctx, {
      approvalId: assertUuidParam(id, "approvalId"),
      decision: body.decision,
      comment: body.comment,
      channel: ctx.authMethod === "api_key" ? "api" : "web_ui",
      dispatcher: getQueueDispatcher(),
    });

    return NextResponse.json({ approval: updated });
  } catch (err) {
    return jsonError(err);
  }
}
