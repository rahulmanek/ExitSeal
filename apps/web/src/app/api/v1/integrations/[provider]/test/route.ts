import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getConnectorAdapter } from "@exitseal/connectors";
import {
  appendAuditLog,
  decryptIntegrationCredentials,
  getDb,
  integrations,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  try {
    const ctx = await requireAuthorized(req, "integrations:write");
    const { provider } = await context.params;
    const adapter = getConnectorAdapter(provider);
    if (!adapter) {
      return NextResponse.json({ error: "Unknown connector" }, { status: 404 });
    }

    const db = getDb();
    const [row] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.tenantId, ctx.activeTenantId),
          eq(integrations.provider, provider)
        )
      )
      .limit(1);

    const credentials = row?.credentialsEncrypted
      ? await decryptIntegrationCredentials(
          db,
          ctx.activeTenantId,
          row.credentialsEncrypted
        )
      : null;

    const testResult = await adapter.testConnection({
      tenantId: ctx.activeTenantId,
      provider,
      mode: row?.mode ?? "live",
      planTier: row?.planTier ?? "standard",
      config: row?.config ?? {},
      credentials,
    });

    if (row) {
      await db
        .update(integrations)
        .set({
          lastTestedAt: new Date(),
          lastStatus: testResult.status,
          lastError: testResult.ok ? null : testResult.message,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, row.id));
    }

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "integration.tested",
      objectType: "integration",
      objectId: row?.id ?? provider,
      ipAddress: ctx.ipAddress,
      metadata: { provider, ok: testResult.ok, status: testResult.status, message: testResult.message },
    });

    return NextResponse.json(testResult);
  } catch (err) {
    return jsonError(err);
  }
}
