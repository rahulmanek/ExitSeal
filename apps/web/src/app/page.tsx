import { redirect } from "next/navigation";
import { eq, or } from "drizzle-orm";
import {
  adminUsers,
  getDb,
  isRuntimeEnvConfigured,
  isWorkspaceInitialized,
  listPermissions,
  tenants,
} from "@exitseal/db";
import { resolveAuthContext } from "@/lib/server-context";
import { ExitSealConsole } from "@/components/ExitSealConsole";
import type { SessionInfo } from "@/components/types";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!isRuntimeEnvConfigured()) {
    redirect("/setup");
  }

  let ctx;
  try {
    ctx = await resolveAuthContext();
  } catch {
    try {
      if (!(await isWorkspaceInitialized(getDb()))) {
        redirect("/setup");
      }
    } catch {
      redirect("/setup");
    }
    redirect("/login");
  }

  if (!ctx.mfaCompleted || ctx.requireMfaEnrollment) {
    redirect("/login");
  }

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

  if (!activeTenant) {
    redirect("/login");
  }

  const [userRow] = await db
    .select({ mspTenantAccess: adminUsers.mspTenantAccess })
    .from(adminUsers)
    .where(eq(adminUsers.id, ctx.actorId))
    .limit(1);

  const accessibleTenants = await db
    .select({
      id: tenants.id,
      slug: tenants.slug,
      name: tenants.name,
      dataRegion: tenants.dataRegion,
    })
    .from(tenants)
    .where(
      or(
        eq(tenants.id, ctx.homeTenantId),
        eq(tenants.parentTenantId, ctx.homeTenantId)
      )
    );

  for (const id of userRow?.mspTenantAccess ?? []) {
    if (!accessibleTenants.some((t) => t.id === id)) {
      const [extra] = await db
        .select({
          id: tenants.id,
          slug: tenants.slug,
          name: tenants.name,
          dataRegion: tenants.dataRegion,
        })
        .from(tenants)
        .where(eq(tenants.id, id))
        .limit(1);
      if (extra) accessibleTenants.push(extra);
    }
  }

  const initialSession: SessionInfo = {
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
  };

  return <ExitSealConsole initialSession={initialSession} />;
}
