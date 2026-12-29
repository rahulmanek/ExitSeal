import { eq } from "drizzle-orm";
import { loadWorkspaceEnv } from "./env-loader";
import { appendAuditLog } from "./audit-writer";
import { createTenantAdminUser, provisionTenant } from "./auth-service";
import { closeDb, getDb } from "./client";
import { DEFAULT_CONNECTOR_CATALOG } from "./connector-catalog";
import { runMigrations } from "./migrate";
import {
  integrations,
  tenants,
  workflowPolicies,
  type DataRegion,
} from "./schema";

loadWorkspaceEnv();

function readFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith("--")) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const VALID_REGIONS = new Set<DataRegion>([
  "us-east",
  "eu-central",
  "ap-southeast",
  "on-prem",
]);

/**
 * Creates a clean production ExitSeal workspace and initial OWNER account
 * without inserting demo employees, runs, or mock assets.
 */
async function bootstrapProductionWorkspace() {
  const slug = (
    readFlag("slug") ??
    process.env.BOOTSTRAP_TENANT_SLUG ??
    "primary"
  )
    .trim()
    .toLowerCase();
  const orgName = (
    readFlag("name") ??
    process.env.BOOTSTRAP_TENANT_NAME ??
    "ExitSeal Organization"
  ).trim();
  const rawRegion = (
    readFlag("region") ??
    process.env.BOOTSTRAP_REGION ??
    "us-east"
  ).trim() as DataRegion;
  const dataRegion: DataRegion = VALID_REGIONS.has(rawRegion)
    ? rawRegion
    : "us-east";

  const adminEmail = (
    readFlag("email") ??
    process.env.BOOTSTRAP_ADMIN_EMAIL ??
    ""
  )
    .trim()
    .toLowerCase();
  const adminName = (
    readFlag("owner-name") ??
    process.env.BOOTSTRAP_ADMIN_NAME ??
    "Workspace Owner"
  ).trim();
  const adminPassword =
    readFlag("password") ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";

  const requireAdminMfa = process.argv.includes("--no-mfa")
    ? false
    : process.env.BOOTSTRAP_REQUIRE_MFA !== "false";

  if (!adminEmail || !adminEmail.includes("@")) {
    throw new Error(
      "BOOTSTRAP_ADMIN_EMAIL (or --email <email>) is required for production bootstrap."
    );
  }
  if (adminPassword.length < 12) {
    throw new Error(
      "BOOTSTRAP_ADMIN_PASSWORD (or --password <pw>) must be at least 12 characters."
    );
  }

  const db = getDb();
  await runMigrations(db);

  const existing = await db
    .select({ id: tenants.id, slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.slug, slug))
    .limit(1);

  if (existing[0]) {
    console.log(
      `[bootstrap] Tenant "${slug}" already exists (id=${existing[0].id}); skipping.`
    );
    return;
  }

  const tenant = await provisionTenant(db, {
    slug,
    name: orgName,
    dataRegion,
    plan: "enterprise",
    requireAdminMfa,
  });

  const owner = await createTenantAdminUser(db, {
    tenantId: tenant.id,
    email: adminEmail,
    name: adminName,
    password: adminPassword,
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
    actorLabel: "system:bootstrap",
    action: "tenant.bootstrapped",
    objectType: "tenant",
    objectId: tenant.id,
    metadata: {
      ownerEmail: owner.email,
      requireAdminMfa,
      connectorsCatalogCount: DEFAULT_CONNECTOR_CATALOG.length,
    },
  });

  console.log(
    `[bootstrap] ExitSeal workspace "${orgName}" (${slug}) created with owner ${owner.email} (requireAdminMfa=${requireAdminMfa}).`
  );
}

bootstrapProductionWorkspace()
  .then(() => closeDb())
  .catch(async (err) => {
    console.error("[bootstrap] Failed:", err instanceof Error ? err.message : err);
    await closeDb().catch(() => {});
    process.exit(1);
  });
