import type { WorkflowType } from "@exitseal/db";

export interface PlannedTaskSpec {
  phase:
    | "pre_checks"
    | "kill_switch"
    | "identity_disable"
    | "token_revocation"
    | "data_handoff"
    | "saas_deprovision"
    | "device_mdm"
    | "approval_gate"
    | "holding_wait"
    | "post_scan"
    | "final_cleanup";
  stepKey: string;
  name: string;
  connectorProvider: string | null;
  actionType: string;
  isDestructive: boolean;
  requiresDualControl: boolean;
  dependsOn: string[];
  initialStatus?: "pending" | "awaiting_approval" | "blocked_legal_hold";
}

export interface PlanContext {
  workflowType: WorkflowType;
  enabledProviders: string[];
  hasDevices: boolean;
  deviceProviders: Array<"intune" | "jamf">;
  hasSharedOrFirstUserAssets: boolean;
  requireManagerApproval: boolean;
  requireDualControlForDelete: boolean;
  hasActiveLegalHold: boolean;
  autoWipeDevices: boolean;
  isImmediateCutoff: boolean;
  isScimManagedAtlassian: boolean;
}

function hasProvider(ctx: PlanContext, provider: string): boolean {
  return ctx.enabledProviders.includes(provider);
}

/**
 * Generates an explicit, ordered, parallelizable DAG of workflow tasks tailored
 * to each of the 7 lifecycle scenarios and real-world API ordering dependencies.
 */
export function buildWorkflowPlan(ctx: PlanContext): PlannedTaskSpec[] {
  const tasks: PlannedTaskSpec[] = [];

  if (ctx.workflowType === "legal_hold_freeze") {
    tasks.push({
      phase: "pre_checks",
      stepKey: "legal_hold_seal_custody",
      name: "Seal Legal Hold custody & export archive manifest",
      connectorProvider: null,
      actionType: "legal_hold_export",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: [],
    });
    if (hasProvider(ctx, "google_workspace")) {
      tasks.push({
        phase: "identity_disable",
        stepKey: "disable_google_workspace",
        name: "Suspend Google Workspace login (preserve data under Legal Hold)",
        connectorProvider: "google_workspace",
        actionType: "disable_user",
        isDestructive: false,
        requiresDualControl: false,
        dependsOn: ["legal_hold_seal_custody"],
      });
    }
    if (hasProvider(ctx, "entra_id")) {
      tasks.push({
        phase: "identity_disable",
        stepKey: "disable_entra_id",
        name: "Disable Entra ID sign-in (preserve mailbox under Legal Hold)",
        connectorProvider: "entra_id",
        actionType: "disable_user",
        isDestructive: false,
        requiresDualControl: false,
        dependsOn: ["legal_hold_seal_custody"],
      });
    }
    return tasks;
  }

  if (ctx.workflowType === "internal_transfer") {
    // Mover flow: diff role entitlements without disabling core accounts
    tasks.push({
      phase: "pre_checks",
      stepKey: "snapshot_pre_mover",
      name: "Capture pre-transfer role & access snapshot",
      connectorProvider: null,
      actionType: "capture_snapshot",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: [],
    });
    for (const provider of ["entra_id", "slack", "github"]) {
      if (hasProvider(ctx, provider)) {
        tasks.push({
          phase: "saas_deprovision",
          stepKey: `mover_update_${provider}`,
          name: `Update role groups/channels in ${provider} (remove old, provision new)`,
          connectorProvider: provider,
          actionType: "update_groups_mover",
          isDestructive: false,
          requiresDualControl: false,
          dependsOn: ["snapshot_pre_mover"],
        });
      }
    }
    return tasks;
  }

  if (ctx.workflowType === "leave_of_absence") {
    // Freeze flow: suspend external access & revoke active sessions, NO deletion or data transfer
    tasks.push({
      phase: "pre_checks",
      stepKey: "snapshot_pre_loa",
      name: "Capture pre-leave access snapshot (preserve data & ownership)",
      connectorProvider: null,
      actionType: "capture_snapshot",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: [],
    });
    for (const provider of ["entra_id", "google_workspace", "okta", "slack", "onepassword"]) {
      if (hasProvider(ctx, provider)) {
        tasks.push({
          phase: "identity_disable",
          stepKey: `loa_freeze_${provider}`,
          name: `Suspend sign-in (freeze) in ${provider}`,
          connectorProvider: provider,
          actionType: "disable_user",
          isDestructive: false,
          requiresDualControl: false,
          dependsOn: ["snapshot_pre_loa"],
        });
      }
    }
    return tasks;
  }

  if (ctx.workflowType === "rehire_reassemble") {
    tasks.push({
      phase: "pre_checks",
      stepKey: "load_rehire_snapshot",
      name: "Load archived access snapshot within rehire window",
      connectorProvider: null,
      actionType: "rehire_load_snapshot",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: [],
    });
    for (const provider of ["entra_id", "google_workspace", "okta", "slack", "gitlab", "onepassword"]) {
      if (hasProvider(ctx, provider)) {
        tasks.push({
          phase: "identity_disable",
          stepKey: `rehire_reactivate_${provider}`,
          name: `Reactivate account in ${provider}`,
          connectorProvider: provider,
          actionType: "reactivate_user",
          isDestructive: false,
          requiresDualControl: false,
          dependsOn: ["load_rehire_snapshot"],
        });
      }
    }
    return tasks;
  }

  // Standard Full Offboard Flows:
  // planned_resignation, immediate_termination (kill-switch), contractor_expiration
  tasks.push({
    phase: "pre_checks",
    stepKey: "capture_pre_offboard_snapshot",
    name: "Capture access snapshot & notify manager/IT",
    connectorProvider: hasProvider(ctx, "slack_chatops")
      ? "slack_chatops"
      : hasProvider(ctx, "teams_chatops")
        ? "teams_chatops"
        : null,
    actionType: "capture_snapshot",
    isDestructive: false,
    requiresDualControl: false,
    dependsOn: [],
  });

  if (ctx.hasSharedOrFirstUserAssets) {
    tasks.push({
      phase: "pre_checks",
      stepKey: "rotate_shared_and_owner_accounts",
      name: "Transfer first-user ownership & flag shared secrets for rotation",
      connectorProvider: null,
      actionType: "rotate_shared_secret",
      isDestructive: false,
      requiresDualControl: ctx.requireDualControlForDelete,
      dependsOn: ["capture_pre_offboard_snapshot"],
    });
  }

  const preGateDeps = ctx.hasSharedOrFirstUserAssets
    ? ["capture_pre_offboard_snapshot", "rotate_shared_and_owner_accounts"]
    : ["capture_pre_offboard_snapshot"];

  // Kill-switch & Identity Disablement
  // Crucial real-world constraint: Google Drive/Gmail DWD works while SUSPENDED, breaks if DELETED!
  // Entra ID: disable FIRST, then revokeSignInSessions!
  // Atlassian Guard SCIM: disable upstream IdP (Okta/Entra) FIRST so SCIM doesn't overwrite Atlassian!
  const idDisableKeys: string[] = [];

  for (const idp of ["entra_id", "google_workspace", "okta"]) {
    if (!hasProvider(ctx, idp)) continue;
    const disableKey = `disable_${idp}`;
    const revokeSessKey = `revoke_sessions_${idp}`;
    const revokeOAuthKey = `revoke_oauth_${idp}`;
    idDisableKeys.push(disableKey, revokeSessKey);

    tasks.push({
      phase: ctx.workflowType === "immediate_termination" ? "kill_switch" : "identity_disable",
      stepKey: disableKey,
      name: `Disable / suspend primary identity in ${idp}`,
      connectorProvider: idp,
      actionType: "disable_user",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: preGateDeps,
    });

    tasks.push({
      phase: "token_revocation",
      stepKey: revokeSessKey,
      name: `Revoke active sessions & refresh tokens in ${idp}`,
      connectorProvider: idp,
      actionType: "revoke_sessions",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: [disableKey],
    });

    if (idp === "entra_id" || idp === "google_workspace") {
      tasks.push({
        phase: "token_revocation",
        stepKey: revokeOAuthKey,
        name: `Revoke third-party OAuth grants & app tokens in ${idp}`,
        connectorProvider: idp,
        actionType: "revoke_oauth",
        isDestructive: false,
        requiresDualControl: false,
        dependsOn: [disableKey],
      });
    }
  }

  // Data Handoff (runs after Google/Entra suspension so DWD works safely without active user tampering)
  const handoffKeys: string[] = [];
  if (hasProvider(ctx, "google_workspace")) {
    const gwsDeps = idDisableKeys.includes("disable_google_workspace")
      ? ["disable_google_workspace"]
      : preGateDeps;
    tasks.push({
      phase: "data_handoff",
      stepKey: "gws_transfer_drive",
      name: "Transfer Google Drive ownership (excluding Shared Drives) to delegate",
      connectorProvider: "google_workspace",
      actionType: "transfer_data",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: gwsDeps,
    });
    tasks.push({
      phase: "data_handoff",
      stepKey: "gws_email_delegation",
      name: "Configure Gmail mailbox delegation/routing to manager",
      connectorProvider: "google_workspace",
      actionType: "email_routing",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: gwsDeps,
    });
    handoffKeys.push("gws_transfer_drive", "gws_email_delegation");
  }

  if (hasProvider(ctx, "entra_id")) {
    const entraDeps = idDisableKeys.includes("disable_entra_id")
      ? ["disable_entra_id"]
      : preGateDeps;
    tasks.push({
      phase: "data_handoff",
      stepKey: "m365_shared_mailbox_handoff",
      name: "Convert M365 mailbox to Shared Mailbox (Exchange PowerShell / Runbook)",
      connectorProvider: "entra_id",
      actionType: "email_routing",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: entraDeps,
    });
    tasks.push({
      phase: "data_handoff",
      stepKey: "m365_remove_licenses",
      name: "Reclaim M365 paid licenses via Microsoft Graph",
      connectorProvider: "entra_id",
      actionType: "remove_licenses",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: entraDeps,
    });
    handoffKeys.push("m365_shared_mailbox_handoff", "m365_remove_licenses");
  }

  // Core & Extended SaaS Deprovisioning (parallelized after IdP disablement!)
  const saasKeys: string[] = [];
  const saasDeps = idDisableKeys.length > 0 ? idDisableKeys : preGateDeps;

  for (const saas of ["slack", "github", "gitlab", "aws_iam", "zoom", "salesforce", "atlassian", "onepassword"]) {
    if (!hasProvider(ctx, saas)) continue;
    const key = `deprovision_${saas}`;
    saasKeys.push(key);

    if (saas === "github") {
      const patKey = "revoke_github_pats";
      saasKeys.push(patKey);
      tasks.push({
        phase: "token_revocation",
        stepKey: patKey,
        name: "Revoke GitHub Fine-Grained PATs",
        connectorProvider: "github",
        actionType: "revoke_oauth",
        isDestructive: false,
        requiresDualControl: false,
        dependsOn: saasDeps,
      });
    }

    tasks.push({
      phase: "saas_deprovision",
      stepKey: key,
      name:
        saas === "atlassian" && ctx.isScimManagedAtlassian
          ? "Verify Atlassian suspension after upstream IdP SCIM sync"
          : `Deactivate / remove user access in ${saas}`,
      connectorProvider: saas,
      actionType: saas === "github" ? "remove_from_org" : "disable_user",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: saasDeps,
    });

    if (saas === "zoom" || saas === "salesforce") {
      const transferKey = `transfer_${saas}_assets`;
      saasKeys.push(transferKey);
      tasks.push({
        phase: "data_handoff",
        stepKey: transferKey,
        name: `Transfer ${saas} recordings/records ownership`,
        connectorProvider: saas,
        actionType: "transfer_data",
        isDestructive: false,
        requiresDualControl: false,
        dependsOn: [key],
      });
    }
  }

  // MDM Device Lock / Wipe
  const deviceKeys: string[] = [];
  if (ctx.hasDevices) {
    for (const mdm of ctx.deviceProviders) {
      if (!hasProvider(ctx, mdm)) continue;
      const action = ctx.autoWipeDevices ? "wipe_device" : "lock_device";
      const key = `mdm_${action}_${mdm}`;
      deviceKeys.push(key);
      tasks.push({
        phase: "device_mdm",
        stepKey: key,
        name: `${ctx.autoWipeDevices ? "Wipe" : "Remote lock"} corporate endpoint(s) via ${mdm}`,
        connectorProvider: mdm,
        actionType: action,
        isDestructive: ctx.autoWipeDevices,
        requiresDualControl: ctx.autoWipeDevices && ctx.requireDualControlForDelete,
        dependsOn: saasDeps,
      });
    }
  }

  // Manager / Admin Approval Gate (verify data transfer complete before final cleanup)
  const revocationDeps = [...idDisableKeys, ...handoffKeys, ...saasKeys, ...deviceKeys];
  let gateDeps = revocationDeps;

  if (ctx.requireManagerApproval) {
    tasks.push({
      phase: "approval_gate",
      stepKey: "manager_handoff_approval",
      name: "Manager & IT sign-off verifying access cut-off and data handoff",
      connectorProvider: null,
      actionType: "human_approval",
      isDestructive: false,
      requiresDualControl: false,
      dependsOn: revocationDeps,
      initialStatus: "awaiting_approval",
    });
    gateDeps = ["manager_handoff_approval"];
  }

  // Post-offboarding Residual Access Scan ("find missed access paths")
  tasks.push({
    phase: "post_scan",
    stepKey: "residual_access_scan",
    name: "Post-offboarding residual access & orphaned token scan",
    connectorProvider: null,
    actionType: "residual_scan",
    isDestructive: false,
    requiresDualControl: false,
    dependsOn: gateDeps,
  });

  // Final Account Deletion after holding period — BLOCKED if Legal Hold active, requires Dual Control!
  for (const delProvider of ["entra_id", "google_workspace", "okta", "zoom"]) {
    if (!hasProvider(ctx, delProvider)) continue;
    tasks.push({
      phase: "final_cleanup",
      stepKey: `final_delete_${delProvider}`,
      name: `Permanently delete ${delProvider} account (post holding-period)`,
      connectorProvider: delProvider,
      actionType: "delete_account",
      isDestructive: true,
      requiresDualControl: ctx.requireDualControlForDelete,
      dependsOn: ["residual_access_scan"],
      initialStatus: ctx.hasActiveLegalHold ? "blocked_legal_hold" : "pending",
    });
  }

  return tasks;
}
