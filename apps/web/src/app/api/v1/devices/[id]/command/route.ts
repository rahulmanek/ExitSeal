import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { executeDeviceCommand } from "@exitseal/workflow";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

const CommandSchema = z.object({ command: z.enum(["lock", "wipe"]) });

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "devices:lock_wipe");
    const { id } = await context.params;
    const body = CommandSchema.parse(await req.json());
    const result = await executeDeviceCommand(getDb(), ctx, {
      deviceId: assertUuidParam(id, "deviceId"),
      command: body.command,
    });
    return NextResponse.json({
      device: { ...result.device, wipePinEncrypted: undefined },
      outcome: result.outcome,
    });
  } catch (err) {
    return jsonError(err);
  }
}
