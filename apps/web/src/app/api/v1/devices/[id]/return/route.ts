import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { confirmDeviceReturn } from "@exitseal/workflow";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

const ReturnSchema = z.object({
  returnStatus: z.enum([
    "box_shipped",
    "in_transit",
    "returned_verified",
    "lost_stolen",
  ]),
  trackingNumber: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "devices:return_verify");
    const { id } = await context.params;
    const body = ReturnSchema.parse(await req.json());
    const updated = await confirmDeviceReturn(getDb(), ctx, {
      deviceId: assertUuidParam(id, "deviceId"),
      ...body,
    });
    return NextResponse.json({ device: updated });
  } catch (err) {
    return jsonError(err);
  }
}
