import { NextResponse, type NextRequest } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getConnectorAdapter, listConnectorAdapters } from "@exitseal/connectors";
import { maskSecretHint } from "@exitseal/crypto";
import {
  appendAuditLog,
  encryptIntegrationCredentials,
  getDb,
  integrations,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "integrations:read");
    const db = getDb();
    const rows = await db
      .select({
        id: integrations.id,
        provider: integrations.provider,
        displayName: integrations.displayName,
        category: integrations.category,
        enabled: integrations.enabled,
        mode: integrations.mode,
        planTier: integrations.planTier,
        config: integrations.config,
        credentialsKeyVersion: integrations.credentialsKeyVersion,
        credentialsHint: integrations.credentialsHint,
        capabilities: integrations.capabilities,
        lastTestedAt: integrations.lastTestedAt,
        lastStatus: integrations.lastStatus,
        lastError: integrations.lastError,
        updatedAt: integrations.updatedAt,
      })
      .from(integrations)
      .where(eq(integrations.tenantId, ctx.activeTenantId))
      .orderBy(asc(integrations.category), asc(integrations.displayName));

    // Never return encrypted credentials ciphertext to client code
    const configuredMap = new Map(rows.map((r) => [r.provider, r]));
    const fullCatalog = listConnectorAdapters().map((adapter) => {
      const existing = configuredMap.get(adapter.provider);
      if (existing) return existing;
      return {
        id: null,
        provider: adapter.provider,
        displayName: adapter.displayName,
        category: adapter.category,
        enabled: false,
        mode: "live" as const,
        planTier: "standard",
        config: {},
        credentialsKeyVersion: 1,
        credentialsHint: null,
        capabilities: adapter.defaultCapabilities,
        lastTestedAt: null,
        lastStatus: "unconfigured" as const,
        lastError: null,
        updatedAt: null,
      };
    });

    return NextResponse.json({ integrations: fullCatalog });
  } catch (err) {
    return jsonError(err);
  }
}

const UpsertIntegrationSchema = z.object({
  provider: z.string().min(1),
  enabled: z.boolean(),
  mode: z.enum(["live", "read_only_discovery", "sandbox"]).default("live"),
  planTier: z.string().default("standard"),
  config: z.record(z.unknown()).default({}),
  credentials: z.record(z.string()).optional(),
});

export async function PUT(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "integrations:write");
    const body = UpsertIntegrationSchema.parse(await req.json());
    const adapter = getConnectorAdapter(body.provider);
    if (!adapter) {
      return NextResponse.json(
        { error: `Unknown connector provider: ${body.provider}` },
        { status: 400 }
      );
    }

    if (
      body.mode === "sandbox" &&
      (process.env.EXITSEAL_ENABLE_SANDBOX_TARGETS ??
        process.env.OFFBOARD_ENABLE_SANDBOX_TARGETS) !== "true" &&
      process.env.NODE_ENV === "production"
    ) {
      return NextResponse.json(
        { error: "Sandbox connector mode is disabled in production" },
        { status: 403 }
      );
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.tenantId, ctx.activeTenantId),
          eq(integrations.provider, body.provider)
        )
      )
      .limit(1);

    let credentialsEncrypted = existing?.credentialsEncrypted ?? null;
    let credentialsKeyVersion = existing?.credentialsKeyVersion ?? 1;
    let credentialsHint = existing?.credentialsHint ?? null;

    if (body.credentials && Object.keys(body.credentials).length > 0) {
      const encrypted = await encryptIntegrationCredentials(
        db,
        ctx.activeTenantId,
        body.credentials
      );
      credentialsEncrypted = encrypted.ciphertext;
      credentialsKeyVersion = encrypted.keyVersion;
      const firstSecretVal = Object.values(body.credentials)[0] ?? "";
      credentialsHint = maskSecretHint(firstSecretVal);
    }

    const capabilities = adapter.getCapabilities({
      tenantId: ctx.activeTenantId,
      provider: body.provider,
      mode: body.mode,
      planTier: body.planTier,
      config: body.config,
      credentials: null,
    });

    const nextStatus = !credentialsEncrypted
      ? "unconfigured"
      : body.mode === "read_only_discovery"
        ? "read_only"
        : "connected";

    let saved;
    if (existing) {
      const [updated] = await db
        .update(integrations)
        .set({
          enabled: body.enabled,
          mode: body.mode,
          planTier: body.planTier,
          config: body.config,
          credentialsEncrypted,
          credentialsKeyVersion,
          credentialsHint,
          capabilities,
          lastStatus: nextStatus,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, existing.id))
        .returning();
      saved = updated!;
    } else {
      const [inserted] = await db
        .insert(integrations)
        .values({
          tenantId: ctx.activeTenantId,
          provider: body.provider,
          displayName: adapter.displayName,
          category: adapter.category,
          enabled: body.enabled,
          mode: body.mode,
          planTier: body.planTier,
          config: body.config,
          credentialsEncrypted,
          credentialsKeyVersion,
          credentialsHint,
          capabilities,
          lastStatus: nextStatus,
        })
        .returning();
      saved = inserted!;
    }

    await appendAuditLog(db, {
      tenantId: ctx.activeTenantId,
      actorType: ctx.authMethod === "api_key" ? "api_key" : "admin_user",
      actorId: ctx.actorId,
      actorLabel: ctx.actorEmail,
      action: "integration.updated",
      objectType: "integration",
      objectId: saved.id,
      ipAddress: ctx.ipAddress,
      metadata: {
        provider: body.provider,
        enabled: body.enabled,
        mode: body.mode,
        planTier: body.planTier,
        credentialsUpdated: Boolean(body.credentials),
      },
    });

    return NextResponse.json({
      integration: {
        ...saved,
        credentialsEncrypted: undefined,
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
