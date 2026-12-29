import { NextResponse, type NextRequest } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  apiKeys,
  appendAuditLog,
  createTenantApiKey,
  getDb,
  rotateTenantEncryptionKey,
  tenants,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "audit:read");
    const db = getDb();
    const [tenant] = await db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        deploymentMode: tenants.deploymentMode,
        dataRegion: tenants.dataRegion,
        plan: tenants.plan,
        ipAllowlist: tenants.ipAllowlist,
        requireAdminMfa: tenants.requireAdminMfa,
        breakGlassEnabled: tenants.breakGlassEnabled,
        dualControlRequiredActions: tenants.dualControlRequiredActions,
        defaultHoldingPeriodDays: tenants.defaultHoldingPeriodDays,
        rehireWindowDays: tenants.rehireWindowDays,
        auditRetentionDays: tenants.auditRetentionDays,
        dekKeyVersion: tenants.dekKeyVersion,
      })
      .from(tenants)
      .where(eq(tenants.id, ctx.activeTenantId))
      .limit(1);

    const keys = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        role: apiKeys.role,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.tenantId, ctx.activeTenantId))
      .orderBy(desc(apiKeys.createdAt));

    return NextResponse.json({ tenant, apiKeys: keys });
  } catch (err) {
    return jsonError(err);
  }
}

const UpdatePolicySchema = z.object({
  ipAllowlist: z.array(z.string()).optional(),
  requireAdminMfa: z.boolean().optional(),
  breakGlassEnabled: z.boolean().optional(),
  defaultHoldingPeriodDays: z.number().int().min(0).max(365).optional(),
  rehireWindowDays: z.number().int().min(30).max(1825).optional(),
  auditRetentionDays: z.number().int().min(30).max(3650).optional(),
  dataRegion: z.enum(["us-east", "eu-central", "ap-southeast", "on-prem"]).optional(),
});

export async function PATCH(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "security:manage");
    const body = UpdatePolicySchema.parse(await req.json());
    const db = getDb();

    const [updated] = await db
      .update(tenants)
      .set({
        ...body,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, ctx.activeTenantId))
      .returning();

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "security.policy_updated",
      objectType: "tenant",
      objectId: ctx.activeTenantId,
      ipAddress: ctx.ipAddress,
      metadata: body,
    });

    return NextResponse.json({
      tenant: {
        ...updated,
        dekEncrypted: undefined,
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rotate_dek") }),
  z.object({
    action: z.literal("create_api_key"),
    name: z.string().min(2),
    role: z.enum(["ADMIN", "OPERATOR", "AUDITOR"]).default("OPERATOR"),
    scopes: z.array(z.string()).default(["exitseal:write"]),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  }),
  z.object({
    action: z.literal("revoke_api_key"),
    keyId: z.string().uuid(),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    const body = ActionSchema.parse(await req.json());
    const db = getDb();

    if (body.action === "rotate_dek") {
      const ctx = await requireAuthorized(req, "security:manage");
      const res = await rotateTenantEncryptionKey(db, ctx.activeTenantId);
      await appendAuditLog(db, {
        tenantId: ctx.activeTenantId,
        actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        action: "security.dek_rotated",
        objectType: "tenant",
        objectId: ctx.activeTenantId,
        ipAddress: ctx.ipAddress,
        metadata: res,
      });
      return NextResponse.json(res);
    }

    if (body.action === "create_api_key") {
      const ctx = await requireAuthorized(req, "api_keys:manage");
      const created = await createTenantApiKey(db, ctx, body);
      return NextResponse.json(created, { status: 201 });
    }

    const ctx = await requireAuthorized(req, "api_keys:manage");
    const [revoked] = await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.id, body.keyId), eq(apiKeys.tenantId, ctx.activeTenantId))
      )
      .returning();
    if (!revoked) {
      return NextResponse.json({ error: "API key not found" }, { status: 404 });
    }
    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "api_key.revoked",
      objectType: "api_key",
      objectId: revoked.id,
      ipAddress: ctx.ipAddress,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return jsonError(err);
  }
}
