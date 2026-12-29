import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@exitseal/db";
import { resolveDiscoveredAsset } from "@exitseal/workflow";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

const ResolveSchema = z.object({
  action: z.enum([
    "revoke_oauth",
    "transfer_to_service_account",
    "mark_rotated",
    "dismiss",
  ]),
  serviceAccountTarget: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "discovery:revoke");
    const { id } = await context.params;
    const body = ResolveSchema.parse(await req.json());
    const updated = await resolveDiscoveredAsset(getDb(), ctx, {
      assetId: assertUuidParam(id, "assetId"),
      ...body,
    });
    return NextResponse.json({ asset: updated });
  } catch (err) {
    return jsonError(err);
  }
}
