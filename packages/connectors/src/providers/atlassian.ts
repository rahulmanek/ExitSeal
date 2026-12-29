import {
  classifyHttpFailure,
  connectorFetch,
  requireCredentials,
  resolveBaseUrl,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorAdapter,
  ConnectorContext,
  ConnectorEmployeeTarget,
  ResidualAccountFinding,
} from "../types";

export const atlassianConnector: ConnectorAdapter = {
  provider: "atlassian",
  displayName: "Atlassian Guard (Jira & Confluence)",
  category: "saas",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: ["read:org:admin", "write:org:admin"],
    manualFallbackReason:
      "If Atlassian Guard SCIM sync is enabled via Okta/Entra, direct deactivation is overwritten on the next IdP sync unless the upstream IdP account is disabled first. Deletion has a 14-day grace period.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Atlassian Org API key not configured" };
    }
    const check = requireCredentials(ctx, ["apiKey"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing Atlassian apiKey" };
    const orgId = String(ctx.config.orgId ?? "");
    if (!orgId) return { ok: false, status: "error", message: "Missing Atlassian orgId in config" };
    const base = resolveBaseUrl(ctx, "https://api.atlassian.com");
    const res = await connectorFetch(`${base}/admin/v1/orgs/${encodeURIComponent(orgId)}/users?limit=1`, {
      headers: { Authorization: `Bearer ${check.creds.apiKey}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Atlassian Admin API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: `Connected to Atlassian Admin API (org ${orgId})`,
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["apiKey"]);
    if (!check.ok) return check.outcome;
    const orgId = String(ctx.config.orgId ?? "");
    if (!orgId) return { outcome: "fatal_error", error: "Missing Atlassian orgId config" };
    const base = resolveBaseUrl(ctx, "https://api.atlassian.com");
    const headers = {
      Authorization: `Bearer ${check.creds.apiKey}`,
      "Content-Type": "application/json",
    };

    const accountId = target.externalIdentity?.externalId;
    if (!accountId) {
      return {
        outcome: "manual_required",
        summary: `No Atlassian accountId mapped for ${target.email}`,
        manualInstructions: `Locate ${target.email} in admin.atlassian.com -> Managed accounts and suspend access.`,
        details: { missingField: "externalIdentity.externalId" },
      };
    }

    if (action === "disable_user") {
      const res = await connectorFetch(
        `${base}/admin/v1/orgs/${encodeURIComponent(orgId)}/directory/users/${encodeURIComponent(accountId)}/suspend-access`,
        { method: "POST", headers, body: JSON.stringify({}) }
      );
      if (!res.ok && res.status !== 404) return classifyHttpFailure("atlassian", res, action);
      const scimManaged =
        target.externalIdentity?.managedByIdp === true ||
        ctx.planTier === "scim_guard";
      return {
        outcome: "succeeded",
        summary: scimManaged
          ? `Suspended Atlassian managed account ${accountId} (SCIM Guard warning: ensure upstream IdP account is also disabled so SCIM sync does not re-enable)`
          : `Suspended Atlassian managed account ${accountId} (${target.email})`,
        details: { accountId, scimOverwriteWarning: scimManaged },
      };
    }

    if (action === "delete_account") {
      const res = await connectorFetch(
        `${base}/users/${encodeURIComponent(accountId)}/manage/lifecycle/delete`,
        { method: "POST", headers, body: JSON.stringify({}) }
      );
      if (!res.ok && res.status !== 404) return classifyHttpFailure("atlassian", res, action);
      return {
        outcome: "succeeded",
        summary: `Scheduled Atlassian managed account deletion for ${target.email} (14-day grace period applies)`,
        details: { accountId, gracePeriodDays: 14 },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Atlassian action ${action} requires manual review`,
      manualInstructions: `Review ${target.email} in admin.atlassian.com.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["apiKey"]);
    const orgId = String(ctx.config.orgId ?? "");
    if (!check.ok || !orgId) return [];
    const base = resolveBaseUrl(ctx, "https://api.atlassian.com");
    const res = await connectorFetch<{
      data?: Array<{ account_id: string; email: string; account_status: string }>;
    }>(`${base}/admin/v1/orgs/${encodeURIComponent(orgId)}/users`, {
      headers: { Authorization: `Bearer ${check.creds.apiKey}` },
    });
    if (!res.ok) return [];
    const active = res.data.data?.find(
      (u) => u.email?.toLowerCase() === target.email.toLowerCase() && u.account_status === "active"
    );
    if (!active) return [];
    return [
      {
        provider: "atlassian",
        findingType: "active_atlassian_account",
        severity: "high",
        detail: `Atlassian account ${active.account_id} (${target.email}) is still active`,
        remediationHint: "Suspend via Atlassian Admin API or upstream IdP SCIM",
      },
    ];
  },
};
