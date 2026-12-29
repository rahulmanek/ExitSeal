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

export const gitlabConnector: ConnectorAdapter = {
  provider: "gitlab",
  displayName: "GitLab Groups & Projects",
  category: "saas",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: ["api", "admin_mode"],
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "GitLab token not configured" };
    }
    const check = requireCredentials(ctx, ["token"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing GitLab token" };
    const base = resolveBaseUrl(ctx, "https://gitlab.com");
    const res = await connectorFetch(`${base}/api/v4/user`, {
      headers: { "PRIVATE-TOKEN": check.creds.token! },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `GitLab API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to GitLab REST v4 API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["token"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, "https://gitlab.com");
    const headers = {
      "PRIVATE-TOKEN": check.creds.token!,
      "Content-Type": "application/json",
    };

    let glUserId = target.externalIdentity?.externalId;
    if (!glUserId) {
      const lookup = await connectorFetch<Array<{ id: number }>>(
        `${base}/api/v4/users?search=${encodeURIComponent(target.email)}`,
        { headers }
      );
      if (!lookup.ok) return classifyHttpFailure("gitlab", lookup, "lookup_user");
      if (lookup.data[0]?.id) glUserId = String(lookup.data[0].id);
    }

    if (!glUserId) {
      return {
        outcome: "succeeded",
        summary: `User ${target.email} not found in GitLab`,
        details: { idempotent: true },
      };
    }

    if (action === "disable_user" || action === "remove_from_org") {
      const groupId = typeof ctx.config.rootGroupId === "string" ? ctx.config.rootGroupId : "";
      if (groupId) {
        await connectorFetch(
          `${base}/api/v4/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(glUserId)}`,
          { method: "DELETE", headers }
        );
      }
      const blockRes = await connectorFetch(
        `${base}/api/v4/users/${encodeURIComponent(glUserId)}/block`,
        { method: "POST", headers }
      );
      if (!blockRes.ok && blockRes.status !== 404) {
        return classifyHttpFailure("gitlab", blockRes, action);
      }
      return {
        outcome: "succeeded",
        summary: `Blocked GitLab user ${target.email} (${glUserId}) and removed root group membership`,
        details: { glUserId, groupId },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(
        `${base}/api/v4/users/${encodeURIComponent(glUserId)}/unblock`,
        { method: "POST", headers }
      );
      if (!res.ok) return classifyHttpFailure("gitlab", res, action);
      return {
        outcome: "succeeded",
        summary: `Unblocked GitLab user ${target.email}`,
        details: { glUserId },
      };
    }

    return {
      outcome: "manual_required",
      summary: `GitLab action ${action} requires manual review`,
      manualInstructions: `Review GitLab user ${target.email} in Admin Area.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["token"]);
    if (!check.ok) return [];
    const base = resolveBaseUrl(ctx, "https://gitlab.com");
    const lookup = await connectorFetch<Array<{ id: number; state: string }>>(
      `${base}/api/v4/users?search=${encodeURIComponent(target.email)}`,
      { headers: { "PRIVATE-TOKEN": check.creds.token! } }
    );
    if (!lookup.ok) return [];
    const active = lookup.data.find((u) => u.state === "active");
    if (!active) return [];
    return [
      {
        provider: "gitlab",
        findingType: "active_gitlab_user",
        severity: "high",
        detail: `GitLab user ${active.id} (${target.email}) is still active`,
        remediationHint: "Block GitLab user and remove group memberships",
      },
    ];
  },
};
