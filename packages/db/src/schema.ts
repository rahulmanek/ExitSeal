import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  bigint,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export type AdminRole = "OWNER" | "ADMIN" | "OPERATOR" | "APPROVER" | "AUDITOR";
export type DeploymentMode = "multi_tenant" | "self_hosted";
export type DataRegion = "us-east" | "eu-central" | "ap-southeast" | "on-prem";
export type TenantPlan = "trial" | "basic" | "pro" | "enterprise";

export type EmployeeStatus =
  | "active"
  | "notice_given"
  | "offboarding"
  | "on_leave"
  | "suspended"
  | "terminated"
  | "legal_hold"
  | "archived";

export type WorkflowType =
  | "planned_resignation"
  | "immediate_termination"
  | "contractor_expiration"
  | "internal_transfer"
  | "leave_of_absence"
  | "rehire_reassemble"
  | "legal_hold_freeze";

export type RunStatus =
  | "scheduled"
  | "running"
  | "awaiting_approval"
  | "awaiting_dual_control"
  | "holding_period"
  | "legal_hold"
  | "exception_queue"
  | "completed"
  | "completed_with_manual"
  | "cancelled"
  | "failed";

export type TaskStatus =
  | "pending"
  | "queued"
  | "running"
  | "awaiting_approval"
  | "manual_required"
  | "blocked_legal_hold"
  | "succeeded"
  | "skipped"
  | "failed";

export interface ExternalIdentityRecord {
  externalId?: string;
  username?: string;
  status?: string;
  roles?: string[];
  managedByIdp?: boolean;
  lastSyncedAt?: string;
}

export interface SnapshotEntitlement {
  connector: string;
  role?: string;
  groups?: string[];
  channels?: string[];
  license?: string;
}

export interface IntegrationCapabilities {
  supportsApiDeactivate: boolean;
  supportsSessionRevoke: boolean;
  supportsOAuthRevoke: boolean;
  supportsDataTransfer: boolean;
  supportsDeviceWipe: boolean;
  rateLimitRps?: number;
  manualFallbackReason?: string;
}

export interface ApprovalDecisionRecord {
  approverId: string;
  approverEmail: string;
  role: AdminRole;
  decision: "approved" | "rejected";
  comment?: string;
  channel: "web_ui" | "slack" | "teams" | "api";
  decidedAt: string;
}

export interface CustodyEvent {
  timestamp: string;
  actor: string;
  action: string;
  checksum?: string;
  notes?: string;
}

export interface ResidualFinding {
  provider: string;
  findingType: string;
  severity: "low" | "medium" | "high" | "critical";
  detail: string;
  remediationHint: string;
  resolved: boolean;
}

export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    parentTenantId: uuid("parent_tenant_id"),
    deploymentMode: text("deployment_mode")
      .$type<DeploymentMode>()
      .default("multi_tenant")
      .notNull(),
    dataRegion: text("data_region")
      .$type<DataRegion>()
      .default("us-east")
      .notNull(),
    plan: text("plan").$type<TenantPlan>().default("pro").notNull(),
    ipAllowlist: jsonb("ip_allowlist").$type<string[]>().default([]).notNull(),
    requireAdminMfa: boolean("require_admin_mfa").default(true).notNull(),
    breakGlassEnabled: boolean("break_glass_enabled").default(false).notNull(),
    dualControlRequiredActions: jsonb("dual_control_required_actions")
      .$type<string[]>()
      .default(["DELETE_ACCOUNT", "WIPE_DEVICE", "ROTATE_SHARED_SECRET"])
      .notNull(),
    defaultHoldingPeriodDays: integer("default_holding_period_days")
      .default(30)
      .notNull(),
    rehireWindowDays: integer("rehire_window_days").default(365).notNull(),
    auditRetentionDays: integer("audit_retention_days").default(2555).notNull(),
    dekEncrypted: text("dek_encrypted").notNull(),
    dekKeyVersion: integer("dek_key_version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("tenants_slug_idx").on(table.slug)]
);

export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<AdminRole>().default("ADMIN").notNull(),
    mfaEnabled: boolean("mfa_enabled").default(false).notNull(),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    totpLastAcceptedStep: integer("totp_last_accepted_step"),
    mfaVerifiedAt: timestamp("mfa_verified_at", { withTimezone: true }),
    backupCodesHashes: jsonb("backup_codes_hashes")
      .$type<string[]>()
      .default([])
      .notNull(),
    mspTenantAccess: jsonb("msp_tenant_access")
      .$type<string[]>()
      .default([])
      .notNull(),
    status: text("status").$type<"active" | "disabled">().default("active").notNull(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("admin_users_tenant_email_idx").on(table.tenantId, table.email),
    index("admin_users_tenant_idx").on(table.tenantId),
  ]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    adminUserId: uuid("admin_user_id")
      .references(() => adminUsers.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    activeTenantId: uuid("active_tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    tokenHash: text("token_hash").notNull(),
    mfaCompleted: boolean("mfa_completed").default(false).notNull(),
    ipAddress: text("ip_address").default("127.0.0.1").notNull(),
    userAgent: text("user_agent").default("").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("sessions_token_hash_idx").on(table.tokenHash),
    index("sessions_user_idx").on(table.adminUserId),
  ]
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    createdById: uuid("created_by_id")
      .references(() => adminUsers.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    role: text("role").$type<AdminRole>().default("OPERATOR").notNull(),
    scopes: jsonb("scopes").$type<string[]>().default(["offboard:write"]).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("api_keys_hash_idx").on(table.keyHash),
    index("api_keys_tenant_idx").on(table.tenantId),
  ]
);

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeNumber: text("employee_number"),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    department: text("department").default("Engineering").notNull(),
    title: text("title").default("Software Engineer").notNull(),
    employmentType: text("employment_type")
      .$type<"full_time" | "contractor" | "temp" | "intern">()
      .default("full_time")
      .notNull(),
    status: text("status")
      .$type<EmployeeStatus>()
      .default("active")
      .notNull(),
    managerEmail: text("manager_email"),
    managerName: text("manager_name"),
    timezone: text("timezone").default("UTC").notNull(),
    hrSource: text("hr_source").default("manual").notNull(),
    hrExternalId: text("hr_external_id"),
    terminationDate: timestamp("termination_date", { withTimezone: true }),
    contractEndDate: timestamp("contract_end_date", { withTimezone: true }),
    isPrivileged: boolean("is_privileged").default(false).notNull(),
    isFirstUserOrOwner: boolean("is_first_user_or_owner").default(false).notNull(),
    externalIdentities: jsonb("external_identities")
      .$type<Record<string, ExternalIdentityRecord>>()
      .default({})
      .notNull(),
    riskLevel: text("risk_level")
      .$type<"low" | "medium" | "high" | "critical">()
      .default("low")
      .notNull(),
    gdprPurgedAt: timestamp("gdpr_purged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("employees_tenant_email_idx").on(table.tenantId, table.email),
    index("employees_tenant_status_idx").on(table.tenantId, table.status),
  ]
);

export const employeeAccessSnapshots = pgTable(
  "employee_access_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id")
      .references(() => employees.id, { onDelete: "cascade" })
      .notNull(),
    runId: uuid("run_id"),
    snapshotType: text("snapshot_type")
      .$type<"pre_offboard" | "pre_mover" | "pre_loa" | "archive">()
      .notNull(),
    groups: jsonb("groups").$type<string[]>().default([]).notNull(),
    appEntitlements: jsonb("app_entitlements")
      .$type<SnapshotEntitlement[]>()
      .default([])
      .notNull(),
    deviceSerials: jsonb("device_serials").$type<string[]>().default([]).notNull(),
    sharedAccountsOwned: jsonb("shared_accounts_owned")
      .$type<string[]>()
      .default([])
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("snapshots_tenant_emp_idx").on(table.tenantId, table.employeeId)]
);

export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    provider: text("provider").notNull(),
    displayName: text("display_name").notNull(),
    category: text("category")
      .$type<"idp" | "saas" | "cloud" | "mdm" | "vault" | "hris" | "chatops" | "ticketing">()
      .notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    mode: text("mode")
      .$type<"live" | "read_only_discovery" | "sandbox">()
      .default("live")
      .notNull(),
    planTier: text("plan_tier").default("standard").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().default({}).notNull(),
    credentialsEncrypted: text("credentials_encrypted"),
    credentialsKeyVersion: integer("credentials_key_version").default(1).notNull(),
    credentialsHint: text("credentials_hint"),
    capabilities: jsonb("capabilities")
      .$type<IntegrationCapabilities>()
      .notNull(),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastStatus: text("last_status")
      .$type<"connected" | "degraded" | "error" | "unconfigured" | "read_only">()
      .default("unconfigured")
      .notNull(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("integrations_tenant_provider_idx").on(
      table.tenantId,
      table.provider
    ),
  ]
);

export const offboardingRuns = pgTable(
  "offboarding_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id")
      .references(() => employees.id, { onDelete: "cascade" })
      .notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    workflowType: text("workflow_type").$type<WorkflowType>().notNull(),
    status: text("status").$type<RunStatus>().default("running").notNull(),
    triggerSource: text("trigger_source").default("manual_ui").notNull(),
    hrVerified: boolean("hr_verified").default(false).notNull(),
    hrVerificationNote: text("hr_verification_note"),
    breakGlassUsed: boolean("break_glass_used").default(false).notNull(),
    breakGlassJustification: text("break_glass_justification"),
    riskScore: integer("risk_score").default(0).notNull(),
    riskFactors: jsonb("risk_factors").$type<string[]>().default([]).notNull(),
    delegateEmail: text("delegate_email"),
    targetTimezone: text("target_timezone").default("UTC").notNull(),
    scheduledCutoffAt: timestamp("scheduled_cutoff_at", { withTimezone: true }),
    holdingPeriodEndsAt: timestamp("holding_period_ends_at", {
      withTimezone: true,
    }),
    resumeAt: timestamp("resume_at", { withTimezone: true }),
    moverPayload: jsonb("mover_payload").$type<{
      previousDepartment?: string;
      newDepartment?: string;
      previousTitle?: string;
      newTitle?: string;
      removeGroups?: string[];
      addGroups?: string[];
      removeChannels?: string[];
      addChannels?: string[];
    } | null>(),
    initiatedById: uuid("initiated_by_id"),
    initiatedByActor: text("initiated_by_actor").notNull(),
    certificateHash: text("certificate_hash"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("runs_tenant_idempotency_idx").on(
      table.tenantId,
      table.idempotencyKey
    ),
    index("runs_tenant_status_idx").on(table.tenantId, table.status),
  ]
);

export const workflowTasks = pgTable(
  "workflow_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    runId: uuid("run_id")
      .references(() => offboardingRuns.id, { onDelete: "cascade" })
      .notNull(),
    phase: text("phase").notNull(),
    stepKey: text("step_key").notNull(),
    name: text("name").notNull(),
    connectorProvider: text("connector_provider"),
    actionType: text("action_type").notNull(),
    isDestructive: boolean("is_destructive").default(false).notNull(),
    requiresDualControl: boolean("requires_dual_control").default(false).notNull(),
    dependsOn: jsonb("depends_on").$type<string[]>().default([]).notNull(),
    status: text("status").$type<TaskStatus>().default("pending").notNull(),
    attemptCount: integer("attempt_count").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(5).notNull(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    manualInstructions: text("manual_instructions"),
    remediationNote: text("remediation_note"),
    remediatedById: uuid("remediated_by_id"),
    resultPayload: jsonb("result_payload").$type<Record<string, unknown> | null>(),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("tasks_run_step_key_idx").on(table.runId, table.stepKey),
    index("tasks_tenant_status_idx").on(table.tenantId, table.status),
  ]
);

export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    runId: uuid("run_id")
      .references(() => offboardingRuns.id, { onDelete: "cascade" })
      .notNull(),
    taskId: uuid("task_id").references(() => workflowTasks.id, {
      onDelete: "cascade",
    }),
    approvalType: text("approval_type")
      .$type<
        | "manager_data_handoff"
        | "admin_completion_gate"
        | "dual_control_destructive"
        | "intune_maa_override"
        | "break_glass_audit"
      >()
      .notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    requiredApprovals: integer("required_approvals").default(1).notNull(),
    status: text("status")
      .$type<"pending" | "partially_approved" | "approved" | "rejected" | "expired">()
      .default("pending")
      .notNull(),
    approvals: jsonb("approvals")
      .$type<ApprovalDecisionRecord[]>()
      .default([])
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("approvals_tenant_status_idx").on(table.tenantId, table.status)]
);

export const discoveredAssets = pgTable(
  "discovered_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id").references(() => employees.id, {
      onDelete: "cascade",
    }),
    assetType: text("asset_type")
      .$type<
        | "shadow_saas"
        | "personal_email_signup"
        | "ai_tool"
        | "oauth_grant"
        | "user_api_key"
        | "service_account"
        | "shared_role_account"
        | "first_user_owner"
      >()
      .notNull(),
    appName: text("app_name").notNull(),
    sourceProvider: text("source_provider").notNull(),
    externalRef: text("external_ref"),
    scopesOrPermissions: jsonb("scopes_or_permissions")
      .$type<string[]>()
      .default([])
      .notNull(),
    riskSeverity: text("risk_severity")
      .$type<"low" | "medium" | "high" | "critical">()
      .default("medium")
      .notNull(),
    status: text("status")
      .$type<
        | "active"
        | "revoked"
        | "transferred_to_service_account"
        | "rotation_required"
        | "rotated"
        | "dismissed"
      >()
      .default("active")
      .notNull(),
    ownerShiftTarget: text("owner_shift_target"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
    discoveredAt: timestamp("discovered_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [index("discovered_tenant_emp_idx").on(table.tenantId, table.employeeId)]
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    mdmProvider: text("mdm_provider")
      .$type<"intune" | "jamf" | "manual">()
      .default("manual")
      .notNull(),
    mdmDeviceId: text("mdm_device_id"),
    serialNumber: text("serial_number").notNull(),
    hostname: text("hostname").notNull(),
    platform: text("platform")
      .$type<"macos" | "windows" | "ios" | "linux">()
      .notNull(),
    model: text("model").default("Corporate Laptop").notNull(),
    lockState: text("lock_state")
      .$type<"unlocked" | "lock_requested" | "locked" | "wipe_requested" | "wiped" | "maa_blocked">()
      .default("unlocked")
      .notNull(),
    returnStatus: text("return_status")
      .$type<"assigned" | "box_shipped" | "in_transit" | "returned_verified" | "lost_stolen" | "exempt">()
      .default("assigned")
      .notNull(),
    returnTrackingNumber: text("return_tracking_number"),
    wipePinEncrypted: text("wipe_pin_encrypted"),
    lastCommandId: text("last_command_id"),
    returnedVerifiedAt: timestamp("returned_verified_at", { withTimezone: true }),
    returnedVerifiedById: uuid("returned_verified_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("devices_tenant_serial_idx").on(table.tenantId, table.serialNumber),
    index("devices_tenant_emp_idx").on(table.tenantId, table.employeeId),
  ]
);

export const legalHolds = pgTable(
  "legal_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id")
      .references(() => employees.id, { onDelete: "cascade" })
      .notNull(),
    caseReference: text("case_reference").notNull(),
    matterName: text("matter_name").notNull(),
    reason: text("reason").notNull(),
    custodianEmail: text("custodian_email").notNull(),
    status: text("status").$type<"active" | "released">().default("active").notNull(),
    exportManifest: jsonb("export_manifest")
      .$type<{
        exportedAt?: string;
        archiveLocation?: string;
        sha256Checksum?: string;
        artifacts?: Array<{ source: string; itemCount: number; sizeBytes: number; sha256: string }>;
      }>()
      .default({})
      .notNull(),
    chainOfCustody: jsonb("chain_of_custody")
      .$type<CustodyEvent[]>()
      .default([])
      .notNull(),
    placedById: uuid("placed_by_id").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    releasedById: uuid("released_by_id"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseReason: text("release_reason"),
  },
  (table) => [index("legal_holds_tenant_emp_idx").on(table.tenantId, table.employeeId)]
);

export const residualAccessChecks = pgTable(
  "residual_access_checks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    runId: uuid("run_id")
      .references(() => offboardingRuns.id, { onDelete: "cascade" })
      .notNull(),
    employeeId: uuid("employee_id")
      .references(() => employees.id, { onDelete: "cascade" })
      .notNull(),
    scanTriggeredAt: timestamp("scan_triggered_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    overallStatus: text("overall_status")
      .$type<"clean" | "findings_detected" | "partial_unverified">()
      .notNull(),
    findings: jsonb("findings").$type<ResidualFinding[]>().default([]).notNull(),
  },
  (table) => [index("residual_tenant_run_idx").on(table.tenantId, table.runId)]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    sequenceNum: bigint("sequence_num", { mode: "number" }).notNull(),
    runId: uuid("run_id"),
    actorType: text("actor_type")
      .$type<
        | "admin_user"
        | "api_key"
        | "system_worker"
        | "hris_webhook"
        | "chatops_callback"
      >()
      .notNull(),
    actorId: text("actor_id").notNull(),
    actorLabel: text("actor_label").notNull(),
    action: text("action").notNull(),
    objectType: text("object_type").notNull(),
    objectId: text("object_id").notNull(),
    ipAddress: text("ip_address"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
    prevHash: text("prev_hash").notNull(),
    payloadHash: text("payload_hash").notNull(),
    hmacSignature: text("hmac_signature").notNull(),
    createdAtIso: text("created_at_iso").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("audit_tenant_seq_idx").on(table.tenantId, table.sequenceNum),
    index("audit_tenant_created_idx").on(table.tenantId, table.createdAt),
  ]
);

export const inboundWebhookEvents = pgTable(
  "inbound_webhook_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    provider: text("provider").notNull(),
    externalEventId: text("external_event_id").notNull(),
    signatureValid: boolean("signature_valid").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    processedStatus: text("processed_status")
      .$type<"accepted" | "duplicate" | "rejected" | "processed" | "failed">()
      .notNull(),
    runId: uuid("run_id"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("webhooks_tenant_provider_event_idx").on(
      table.tenantId,
      table.provider,
      table.externalEventId
    ),
  ]
);

export const workflowPolicies = pgTable(
  "workflow_policies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    workflowType: text("workflow_type").$type<WorkflowType>().notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    stepsConfig: jsonb("steps_config")
      .$type<{
        cutoffLocalTime: string;
        holdingPeriodDays: number;
        requireManagerApproval: boolean;
        requireDualControlForDelete: boolean;
        requireHrVerification: boolean;
        enabledConnectors: string[];
        autoWipeDevices: boolean;
        autoExportLegalHold: boolean;
      }>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("policies_tenant_type_idx").on(table.tenantId, table.workflowType)]
);

export const accessReviewCampaigns = pgTable(
  "access_review_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    status: text("status")
      .$type<"draft" | "active" | "completed">()
      .default("active")
      .notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    items: jsonb("items")
      .$type<
        Array<{
          id: string;
          employeeId: string;
          employeeEmail: string;
          reviewerEmail: string;
          appName: string;
          role: string;
          decision: "pending" | "keep" | "revoke";
          decidedAt?: string;
        }>
      >()
      .default([])
      .notNull(),
    createdById: uuid("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("campaigns_tenant_idx").on(table.tenantId)]
);
