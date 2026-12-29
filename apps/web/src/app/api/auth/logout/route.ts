import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { appendAuditLog, getDb, sessions } from "@exitseal/db";
import {
  jsonError,
  resolveAuthContext,
  SESSION_COOKIE_NAME,
} from "@/lib/server-context";

export async function POST(req: NextRequest) {
  try {
    const db = getDb();
    try {
      const ctx = await resolveAuthContext(req);
      if (ctx.sessionId) {
        await db
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(eq(sessions.id, ctx.sessionId));
        await appendAuditLog(db, {
          tenantId: ctx.activeTenantId,
          actorType: "admin_user",
          actorId: ctx.actorId,
          actorLabel: ctx.actorEmail,
          action: "auth.logout",
          objectType: "session",
          objectId: ctx.sessionId,
          ipAddress: ctx.ipAddress,
        });
      }
    } catch {
      // Allow logout even if session already expired
    }

    const res = NextResponse.json({ ok: true });
    res.cookies.delete(SESSION_COOKIE_NAME);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
