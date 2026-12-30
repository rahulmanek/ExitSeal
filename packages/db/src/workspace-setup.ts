import { sql } from "drizzle-orm";
import { appendAuditLog } from "./audit-writer";
import { createTenantAdminUser, provisionTenant } from "./auth-service";
import type { OffboardDb } from "./client";
import { DEFAULT_CONNECTOR_CATALOG } from "./connector-catalog";
import {
  integrations,
  tenants,
  workflowPolicies,
  type DataRegion,
} from "./schema";

export interface WorkspaceBootstrapInput {
  slug: string;
  name: string;
  dataRegion: DataRegion;
  adminEmail: string;
  adminName: string;
  adminPassword: string;
  requireAdminMfa?: boolean;
}

export async function isWorkspaceInitialized(db: OffboardDb): Promise<boolean> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tenants);
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Initializes a clean production ExitSeal workspace and its initial OWNER account.
 * Rejects duplicate initialization when used in first-run web setup mode.
 */
export async function initializeWorkspace(
  db: OffboardDb,
  input: WorkspaceBootstrapInput,
  options?: { requireEmptyDatabase?: boolean }
) {
  const slug = input.slug.trim().toLowerCase();
  const orgName = input.name.trim();
  const adminEmail = input.adminEmail.trim().toLowerCase();
  const adminName = input.adminName.trim() || "Workspace Owner";
  const requireAdminMfa = input.requireAdminMfa ?? true;

  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    throw new Error("Workspace slug must contain lowercase letters, numbers, and hyphens only.");
  }
  if (!adminEmail || !adminEmail.includes("@")) {
    throw new Error("Valid administrator email is required.");
  }
  if (input.adminPassword.length < 12) {
    throw new Error("Administrator password must be at least 12 characters.");
  }

  if (options?.requireEmptyDatabase) {
    const initialized = await isWorkspaceInitialized(db);
    if (initialized) {
      throw new Error("WORKSPACE_ALREADY_INITIALIZED");
    }
  }

  const tenant = await provisionTenant(db, {
    slug,
    name: orgName,
    dataRegion: input.dataRegion,
    plan: "enterprise",
    requireAdminMfa,
  });

  const owner = await createTenantAdminUser(db, {
    tenantId: tenant.id,
    email: adminEmail,
    name: adminName,
    password: input.adminPassword,
    role: "OWNER",
  });

  await db.insert(workflowPolicies).values([
    {
      tenantId: tenant.id,
      name: "Standard Planned Resignation (9am Local Cutoff)",
      workflowType: "planned_resignation",
      isDefault: true,
      stepsConfig: {
        cutoffLocalTime: "09:00",
        holdingPeriodDays: 14,
        requireManagerApproval: true,
        requireDualControlForDelete: true,
        requireHrVerification: false,
        enabledConnectors: [
          "entra_id",
          "google_workspace",
          "okta",
          "slack",
          "github",
          "zoom",
          "salesforce",
          "atlassian",
          "aws_iam",
          "onepassword",
          "intune",
          "jamf",
        ],
        autoWipeDevices: false,
        autoExportLegalHold: true,
      },
    },
    {
      tenantId: tenant.id,
      name: "Emergency Kill-Switch (Immediate Termination)",
      workflowType: "immediate_termination",
      isDefault: true,
      stepsConfig: {
        cutoffLocalTime: "00:00",
        holdingPeriodDays: 30,
        requireManagerApproval: true,
        requireDualControlForDelete: true,
        requireHrVerification: false,
        enabledConnectors: [
          "entra_id",
          "google_workspace",
          "okta",
          "slack",
          "github",
          "aws_iam",
          "zoom",
          "onepassword",
          "intune",
          "jamf",
        ],
        autoWipeDevices: true,
        autoExportLegalHold: true,
      },
    },
  ]);

  await db.insert(integrations).values(
    DEFAULT_CONNECTOR_CATALOG.map((c) => ({
      tenantId: tenant.id,
      provider: c.provider,
      displayName: c.displayName,
      category: c.category,
      enabled: false,
      mode: "live" as const,
      planTier: c.planTier,
      config: {},
      capabilities: c.capabilities,
      lastStatus: "unconfigured" as const,
    }))
  );

  await appendAuditLog(db, {
    tenantId: tenant.id,
    actorType: "system_worker",
    actorId: "bootstrap",
    actorLabel: "system:setup",
    action: "tenant.bootstrapped",
    objectType: "tenant",
    objectId: tenant.id,
    metadata: {
      ownerEmail: owner.email,
      requireAdminMfa,
      connectorsCatalogCount: DEFAULT_CONNECTOR_CATALOG.length,
    },
  });

  return { tenant, owner };
}
