import { eq } from "drizzle-orm";
import { loadWorkspaceEnv } from "./env-loader";
import { closeDb, getDb } from "./client";
import { runMigrations } from "./migrate";
import { tenants, type DataRegion } from "./schema";
import { initializeWorkspace } from "./workspace-setup";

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
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.slug, slug))
    .limit(1);

  if (existing[0]) {
    console.log(
      `[bootstrap] Tenant "${slug}" already exists (id=${existing[0].id}); skipping.`
    );
    return;
  }

  const { owner } = await initializeWorkspace(db, {
    slug,
    name: orgName,
    dataRegion,
    adminEmail,
    adminName,
    adminPassword,
    requireAdminMfa,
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
