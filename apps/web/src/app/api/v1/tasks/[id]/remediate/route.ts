import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { remediateManualTask } from "@exitseal/workflow";
import {
  assertUuidParam,
  getQueueDispatcher,
  jsonError,
  requireAuthorized,
} from "@/lib/server-context";

const RemediateSchema = z.object({
  resolution: z.enum(["mark_resolved", "retry_automated", "skip"]),
  remediationNote: z.string().min(3),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "runs:remediate");
    const { id } = await context.params;
    const body = RemediateSchema.parse(await req.json());

    const updated = await remediateManualTask(getDb(), ctx, {
      taskId: assertUuidParam(id, "taskId"),
      resolution: body.resolution,
      remediationNote: body.remediationNote,
      dispatcher: getQueueDispatcher(),
    });

    return NextResponse.json({ task: updated });
  } catch (err) {
    return jsonError(err);
  }
}
