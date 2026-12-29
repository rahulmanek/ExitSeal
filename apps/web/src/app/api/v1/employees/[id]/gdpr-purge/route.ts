import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@exitseal/db";
import { executeGdprEmployeePurge } from "@exitseal/workflow";
import { assertUuidParam, jsonError, requireAuthorized } from "@/lib/server-context";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "security:manage");
    const { id } = await context.params;
    const purged = await executeGdprEmployeePurge(getDb(), ctx, assertUuidParam(id, "employeeId"));
    return NextResponse.json({ employee: purged });
  } catch (err) {
    return jsonError(err);
  }
}
