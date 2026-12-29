import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb, switchWorkspaceTenant } from "@exitseal/db";
import { jsonError, resolveAuthContext } from "@/lib/server-context";

const SwitchSchema = z.object({ targetTenantId: z.string().uuid() });

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveAuthContext(req);
    const body = SwitchSchema.parse(await req.json());
    const result = await switchWorkspaceTenant(getDb(), ctx, body.targetTenantId);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
