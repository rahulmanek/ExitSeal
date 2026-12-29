import { NextResponse, type NextRequest } from "next/server";
import { eq, or } from "drizzle-orm";
import { adminUsers, getDb, listPermissions, tenants } from "@exitseal/db";
import { jsonError, resolveAuthContext } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveAuthContext(req);
    const db = getDb();

    const [activeTenant] = await db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        dataRegion: tenants.dataRegion,
        plan: tenants.plan,
        deploymentMode: tenants.deploymentMode,
        requireAdminMfa: tenants.requireAdminMfa,
        breakGlassEnabled: tenants.breakGlassEnabled,
        ipAllowlist: tenants.ipAllowlist,
        defaultHoldingPeriodDays: tenants.defaultHoldingPeriodDays,
        rehireWindowDays: tenants.rehireWindowDays,
        auditRetentionDays: tenants.auditRetentionDays,
        dekKeyVersion: tenants.dekKeyVersion,
      })
      .from(tenants)
      .where(eq(tenants.id, ctx.activeTenantId))
      .limit(1);

    const [user] = await db
      .select({ mspTenantAccess: adminUsers.mspTenantAccess })
      .from(adminUsers)
      .where(eq(adminUsers.id, ctx.actorId))
      .limit(1);

    const accessibleTenants = await db
      .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, dataRegion: tenants.dataRegion })
      .from(tenants)
      .where(
        or(
          eq(tenants.id, ctx.homeTenantId),
          eq(tenants.parentTenantId, ctx.homeTenantId)
        )
      );

    const extraIds = user?.mspTenantAccess ?? [];
    for (const id of extraIds) {
      if (!accessibleTenants.some((t) => t.id === id)) {
        const [extra] = await db
          .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, dataRegion: tenants.dataRegion })
          .from(tenants)
          .where(eq(tenants.id, id))
          .limit(1);
        if (extra) accessibleTenants.push(extra);
      }
    }

    return NextResponse.json({
      user: {
        id: ctx.actorId,
        email: ctx.actorEmail,
        name: ctx.actorName,
        role: ctx.role,
        mfaCompleted: ctx.mfaCompleted,
        mfaEnrolled: ctx.mfaEnrolled,
        requireMfaEnrollment: ctx.requireMfaEnrollment,
        permissions: listPermissions(ctx.role),
      },
      activeTenant,
      accessibleTenants,
    });
  } catch (err) {
    return jsonError(err);
  }
}
