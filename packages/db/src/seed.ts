import { eq } from "drizzle-orm";
import { getDb, closeDb } from "./client";
import { DEFAULT_CONNECTOR_CATALOG } from "./connector-catalog";
import { loadWorkspaceEnv } from "./env-loader";
import { runMigrations } from "./migrate";

loadWorkspaceEnv();
import { appendAuditLog } from "./audit-writer";
import {
  createTenantAdminUser,
  provisionTenant,
} from "./auth-service";
import {
  devices,
  discoveredAssets,
  employeeAccessSnapshots,
  employees,
  integrations,
  legalHolds,
  tenants,
  workflowPolicies,
} from "./schema";

export async function seedDatabase() {
  const db = getDb();
  await runMigrations(db);

  const existingAcme = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, "acme-cloud"))
    .limit(1);

  if (existingAcme[0]) {
    console.log("[seed] Database already seeded with acme-cloud tenant.");
    return { skipped: true };
  }

  // Tenant 1: Acme Cloud Technologies (US-East, Pro/Enterprise mid-market SaaS firm)
  const acme = await provisionTenant(db, {
    slug: "acme-cloud",
    name: "Acme Cloud Technologies",
    dataRegion: "us-east",
    plan: "enterprise",
    requireAdminMfa: false, // Allows quick pilot console login; Admins can enforce & enroll TOTP in Security Settings!
  });

  // Tenant 2: Nordic FinTech AB (EU-Central subsidiary / MSP child tenant for multi-tenant isolation & MSP switching)
  const nordic = await provisionTenant(db, {
    slug: "nordic-fintech",
    name: "Nordic FinTech AB",
    dataRegion: "eu-central",
    plan: "pro",
    parentTenantId: acme.id,
    requireAdminMfa: true,
  });

  // Admin accounts for Acme (including 2 Admins for Dual-Control testing, plus Operator, Approver, Auditor)
  const owner = await createTenantAdminUser(db, {
    tenantId: acme.id,
    email: "alex.mercer@acmecloud.io",
    name: "Alex Mercer (Head of IT)",
    password: "ExitSealAdmin!2026",
    role: "OWNER",
    mspTenantAccess: [nordic.id],
  });

  await createTenantAdminUser(db, {
    tenantId: acme.id,
    email: "priya.nair@acmecloud.io",
    name: "Priya Nair (SecOps Lead)",
    password: "ExitSealSecOps!2026",
    role: "ADMIN",
  });

  await createTenantAdminUser(db, {
    tenantId: acme.id,
    email: "jordan.lee@acmecloud.io",
    name: "Jordan Lee (IT Operator)",
    password: "ExitSealOperator!2026",
    role: "OPERATOR",
  });

  await createTenantAdminUser(db, {
    tenantId: acme.id,
    email: "elena.rostova@acmecloud.io",
    name: "Elena Rostova (External SOC2 Auditor)",
    password: "ExitSealAuditor!2026",
    role: "AUDITOR",
  });

  // Isolated admin inside Nordic FinTech AB (cannot see Acme Cloud data!)
  await createTenantAdminUser(db, {
    tenantId: nordic.id,
    email: "sven.lindqvist@nordicfintech.se",
    name: "Sven Lindqvist (Nordic IT Admin)",
    password: "NordicAdmin!2026",
    role: "OWNER",
  });

  // Employees in Acme Cloud
  const [marcus, sarah, devon, chloe, liam] = await db
    .insert(employees)
    .values([
      {
        tenantId: acme.id,
        employeeNumber: "EMP-1042",
        email: "marcus.vance@acmecloud.io",
        fullName: "Marcus Vance",
        department: "Platform Infrastructure",
        title: "Staff SRE",
        employmentType: "full_time",
        status: "notice_given",
        managerEmail: "alex.mercer@acmecloud.io",
        managerName: "Alex Mercer",
        timezone: "America/New_York",
        hrSource: "bamboohr",
        hrExternalId: "bhr_8821",
        terminationDate: new Date(Date.now() + 3 * 86_400_000),
        isPrivileged: true,
        isFirstUserOrOwner: true,
        riskLevel: "critical",
        externalIdentities: {
          entra_id: { externalId: "entra-marcus-1042", status: "active", roles: ["Cloud Admin"] },
          google_workspace: { externalId: "gws-marcus", status: "active" },
          slack: { externalId: "U04MARCUS", username: "mvance", status: "active" },
          github: { username: "mvance-acme", status: "active", roles: ["org-owner"] },
          aws_iam: { username: "marcus.vance", status: "active" },
          zoom: { externalId: "zoom-marcus", status: "active" },
          onepassword: { externalId: "1p-marcus", status: "active" },
        },
      },
      {
        tenantId: acme.id,
        employeeNumber: "EMP-1089",
        email: "sarah.chen@acmecloud.io",
        fullName: "Sarah Chen",
        department: "Enterprise Sales",
        title: "Account Executive",
        employmentType: "full_time",
        status: "active",
        managerEmail: "alex.mercer@acmecloud.io",
        managerName: "Alex Mercer",
        timezone: "America/Los_Angeles",
        hrSource: "workday",
        hrExternalId: "wd_4490",
        isPrivileged: false,
        isFirstUserOrOwner: false,
        riskLevel: "medium",
        externalIdentities: {
          entra_id: { externalId: "entra-sarah-1089", status: "active" },
          google_workspace: { externalId: "gws-sarah", status: "active" },
          slack: { externalId: "U04SARAH", username: "schen", status: "active" },
          salesforce: { externalId: "005SARAH", status: "active" },
          zoom: { externalId: "zoom-sarah", status: "active" },
          atlassian: { externalId: "atl-sarah", managedByIdp: true, status: "active" },
        },
      },
      {
        tenantId: acme.id,
        employeeNumber: "CTR-0211",
        email: "devon.brooks@acmecloud.io",
        fullName: "Devon Brooks",
        department: "Security Engineering",
        title: "Security Contractor",
        employmentType: "contractor",
        status: "active",
        managerEmail: "priya.nair@acmecloud.io",
        managerName: "Priya Nair",
        timezone: "Europe/Dublin",
        hrSource: "bamboohr",
        hrExternalId: "bhr_9104",
        contractEndDate: new Date(Date.now() + 5 * 86_400_000),
        isPrivileged: true,
        isFirstUserOrOwner: false,
        riskLevel: "high",
        externalIdentities: {
          okta: { externalId: "00uDEVON", status: "active" },
          github: { username: "dbrooks-sec", status: "active" },
          slack: { externalId: "U04DEVON", username: "dbrooks", status: "active" },
          aws_iam: { username: "devon.contractor", status: "active" },
        },
      },
      {
        tenantId: acme.id,
        employeeNumber: "EMP-0914",
        email: "chloe.dubois@acmecloud.io",
        fullName: "Chloe Dubois",
        department: "Finance & Legal",
        title: "Controller",
        employmentType: "full_time",
        status: "legal_hold",
        managerEmail: "alex.mercer@acmecloud.io",
        managerName: "Alex Mercer",
        timezone: "Europe/Paris",
        hrSource: "workday",
        hrExternalId: "wd_2190",
        isPrivileged: true,
        riskLevel: "critical",
        externalIdentities: {
          google_workspace: { externalId: "gws-chloe", status: "suspended" },
          entra_id: { externalId: "entra-chloe", status: "disabled" },
          slack: { externalId: "U04CHLOE", status: "deactivated" },
        },
      },
      {
        tenantId: acme.id,
        employeeNumber: "EMP-0712",
        email: "liam.oconnor@acmecloud.io",
        fullName: "Liam O'Connor",
        department: "Product Design",
        title: "Principal Designer",
        employmentType: "full_time",
        status: "archived",
        managerEmail: "alex.mercer@acmecloud.io",
        managerName: "Alex Mercer",
        timezone: "Europe/Dublin",
        hrSource: "rippling",
        hrExternalId: "rip_3301",
        isPrivileged: false,
        riskLevel: "low",
        externalIdentities: {
          google_workspace: { externalId: "gws-liam", status: "archived" },
          slack: { externalId: "U04LIAM", status: "deactivated" },
          atlassian: { externalId: "atl-liam", status: "deactivated" },
        },
      },
    ])
    .returning();

  // Isolated employee in Nordic FinTech AB
  await db.insert(employees).values({
    tenantId: nordic.id,
    employeeNumber: "NF-101",
    email: "astrid.berg@nordicfintech.se",
    fullName: "Astrid Berg",
    department: "Core Banking",
    title: "Principal Engineer",
    employmentType: "full_time",
    status: "active",
    timezone: "Europe/Stockholm",
    hrSource: "manual",
    isPrivileged: true,
    riskLevel: "high",
  });

  // Rehire Snapshot for Liam O'Connor (for Rehire "Reassemble" flow!)
  await db.insert(employeeAccessSnapshots).values({
    tenantId: acme.id,
    employeeId: liam!.id,
    snapshotType: "archive",
    groups: ["design-core", "figma-editors", "product-all"],
    appEntitlements: [
      { connector: "google_workspace", license: "Business Plus", groups: ["design@acmecloud.io"] },
      { connector: "slack", channels: ["#design-crit", "#product-launch", "#eng-design"] },
      { connector: "atlassian", role: "Jira Product User", groups: ["jira-design"] },
    ],
    deviceSerials: ["C02ZN4K9LVDQ"],
    sharedAccountsOwned: [],
    expiresAt: new Date(Date.now() + 300 * 86_400_000),
  });

  // Devices assigned to Acme employees
  await db.insert(devices).values([
    {
      tenantId: acme.id,
      employeeId: marcus!.id,
      mdmProvider: "jamf",
      mdmDeviceId: "jamf-comp-409",
      serialNumber: "FVFF302PQ6L4",
      hostname: "ACME-MBP-1042",
      platform: "macos",
      model: "MacBook Pro 16 M4 Max",
      lockState: "unlocked",
      returnStatus: "assigned",
    },
    {
      tenantId: acme.id,
      employeeId: sarah!.id,
      mdmProvider: "intune",
      mdmDeviceId: "intune-dev-8812",
      serialNumber: "PF3X99K12LEN",
      hostname: "ACME-WIN-1089",
      platform: "windows",
      model: "ThinkPad X1 Carbon Gen 12",
      lockState: "unlocked",
      returnStatus: "assigned",
    },
    {
      tenantId: acme.id,
      employeeId: devon!.id,
      mdmProvider: "jamf",
      mdmDeviceId: "jamf-comp-512",
      serialNumber: "C02HX821MD6R",
      hostname: "ACME-SEC-0211",
      platform: "macos",
      model: "MacBook Pro 14 M3 Pro",
      lockState: "unlocked",
      returnStatus: "assigned",
    },
  ]);

  // Pre-existing Discovered Shadow SaaS, OAuth Grants & First-User Owner Risks for Marcus & Sarah
  await db.insert(discoveredAssets).values([
    {
      tenantId: acme.id,
      employeeId: marcus!.id,
      assetType: "first_user_owner",
      appName: "Zoom Enterprise Primary Owner",
      sourceProvider: "zoom",
      externalRef: "zoom-owner-acct-01",
      scopesOrPermissions: ["billing:admin", "account:owner"],
      riskSeverity: "critical",
      status: "active",
      ownerShiftTarget: "svc-it-platform@acmecloud.io",
      metadata: { note: "Marcus initialized Zoom corporate account; transfer owner before deactivation" },
    },
    {
      tenantId: acme.id,
      employeeId: marcus!.id,
      assetType: "shared_role_account",
      appName: "AWS Production Root / Break-Glass Token",
      sourceProvider: "aws_iam",
      externalRef: "AKIAIOSFODNN7EXAMPLE",
      scopesOrPermissions: ["AdministratorAccess"],
      riskSeverity: "critical",
      status: "rotation_required",
      ownerShiftTarget: "secops-vault@acmecloud.io",
      metadata: { sharedCredential: true },
    },
    {
      tenantId: acme.id,
      employeeId: marcus!.id,
      assetType: "oauth_grant",
      appName: "Notion AI Connector (Signed in with Google)",
      sourceProvider: "google_workspace",
      externalRef: "client_notion_89123.apps.googleusercontent.com",
      scopesOrPermissions: ["drive.readonly", "userinfo.email"],
      riskSeverity: "high",
      status: "active",
      metadata: { lastUsed: new Date(Date.now() - 86_400_000).toISOString() },
    },
    {
      tenantId: acme.id,
      employeeId: sarah!.id,
      assetType: "shadow_saas",
      appName: "ChatGPT Team / OpenAI Workspace (Unsanctioned Signup)",
      sourceProvider: "google_workspace",
      externalRef: "shadow-openai-schen",
      scopesOrPermissions: ["corporate_email_signup"],
      riskSeverity: "high",
      status: "active",
      metadata: { discoveredVia: "email_audit_metadata" },
    },
    {
      tenantId: acme.id,
      employeeId: marcus!.id,
      assetType: "user_api_key",
      appName: "GitHub Fine-Grained PAT (infra-deploy-bot)",
      sourceProvider: "github",
      externalRef: "pat_fg_99120",
      scopesOrPermissions: ["repo:write", "actions:write"],
      riskSeverity: "critical",
      status: "active",
      metadata: { tokenType: "fine_grained" },
    },
  ]);

  // Active Legal Hold for Chloe Dubois (demonstrates deletion/GDPR purge blocking!)
  await db.insert(legalHolds).values({
    tenantId: acme.id,
    employeeId: chloe!.id,
    caseReference: "LIT-2026-0419",
    matterName: "Vendor Contract Dispute Q4",
    reason: "Preservation of all financial correspondence and Drive workpapers",
    custodianEmail: chloe!.email,
    status: "active",
    exportManifest: {
      exportedAt: new Date().toISOString(),
      archiveLocation: "s3://acme-legal-hold-vault-us-east/LIT-2026-0419/chloe.dubois/",
      sha256Checksum: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      artifacts: [
        { source: "google_workspace_mail", itemCount: 4182, sizeBytes: 184320000, sha256: "e3b0c44298fc1c149afbf4c8996fb924" },
        { source: "google_drive", itemCount: 312, sizeBytes: 94210000, sha256: "a4b8c1d2e3f4567890abcdef12345678" },
      ],
    },
    chainOfCustody: [
      {
        timestamp: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        actor: "alex.mercer@acmecloud.io",
        action: "LEGAL_HOLD_PLACED",
        notes: "Hold placed per General Counsel directive LIT-2026-0419",
      },
      {
        timestamp: new Date(Date.now() - 86_400_000).toISOString(),
        actor: "system:legal_hold_exporter",
        action: "CUSTODY_MANIFEST_SEALED",
        checksum: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      },
    ],
    placedById: owner.id,
  });

  // Default Workflow Policies
  await db.insert(workflowPolicies).values([
    {
      tenantId: acme.id,
      name: "Standard Planned Resignation (9am Local Cutoff)",
      workflowType: "planned_resignation",
      isDefault: true,
      stepsConfig: {
        cutoffLocalTime: "09:00",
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
      tenantId: acme.id,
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

  // Pre-seed connector catalog entries for Acme as UNCONFIGURED by default (honest state: never fake active integrations!)
  await db.insert(integrations).values(
    DEFAULT_CONNECTOR_CATALOG.map((c) => ({
      tenantId: acme.id,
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
    tenantId: acme.id,
    actorType: "system_worker",
    actorId: "bootstrap",
    actorLabel: "system:seed",
    action: "tenant.bootstrapped",
    objectType: "tenant",
    objectId: acme.id,
    metadata: {
      employeesCount: 5,
      devicesCount: 3,
      connectorsCatalogCount: DEFAULT_CONNECTOR_CATALOG.length,
    },
  });

  await appendAuditLog(db, {
    tenantId: nordic.id,
    actorType: "system_worker",
    actorId: "bootstrap",
    actorLabel: "system:seed",
    action: "tenant.bootstrapped",
    objectType: "tenant",
    objectId: nordic.id,
    metadata: { parentTenantId: acme.id },
  });

  console.log("[seed] Seeded Acme Cloud Technologies & Nordic FinTech AB cleanly.");
  return { skipped: false, acmeId: acme.id, nordicId: nordic.id };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedDatabase()
    .then(() => closeDb())
    .catch((err) => {
      console.error("[seed] Error:", err);
      process.exit(1);
    });
}
