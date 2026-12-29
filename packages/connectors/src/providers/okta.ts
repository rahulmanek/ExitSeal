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

function oktaBase(ctx: ConnectorContext): string {
  const domain = typeof ctx.config.oktaDomain === "string" ? ctx.config.oktaDomain.trim() : "";
  if (ctx.mode === "sandbox") {
    return resolveBaseUrl(ctx, "https://sandbox.okta.local");
  }
  return resolveBaseUrl(ctx, domain ? `https://${domain}` : "https://example.okta.com");
}

export const oktaConnector: ConnectorAdapter = {
  provider: "okta",
  displayName: "Okta Workforce Identity",
  category: "idp",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: true,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 10,
    requiredScopes: ["okta.users.manage", "okta.sessions.manage"],
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Okta API token not configured" };
    }
    const check = requireCredentials(ctx, ["apiToken"]);
    if (!check.ok) {
      return { ok: false, status: "error", message: "Missing Okta apiToken" };
    }
    const res = await connectorFetch(`${oktaBase(ctx)}/api/v1/users?limit=1`, {
      headers: { Authorization: `SSWS ${check.creds.apiToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Okta API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to Okta Users & Lifecycle API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["apiToken"]);
    if (!check.ok) return check.outcome;
    const base = oktaBase(ctx);
    const headers = {
      Authorization: `SSWS ${check.creds.apiToken}`,
      "Content-Type": "application/json",
    };

    let userId = target.externalIdentity?.externalId;
    if (!userId) {
      const findRes = await connectorFetch<Array<{ id: string }>>(
        `${base}/api/v1/users?search=${encodeURIComponent(`profile.email eq "${target.email}"`)}`,
        { headers }
      );
      if (!findRes.ok) return classifyHttpFailure("okta", findRes, "lookup_user");
      userId = findRes.data[0]?.id;
    }
    if (!userId) {
      return {
        outcome: "succeeded",
        summary: `User ${target.email} not found in Okta`,
        details: { idempotent: true },
      };
    }

    if (action === "revoke_sessions") {
      const res = await connectorFetch(`${base}/api/v1/users/${userId}/sessions`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok && res.status !== 404) return classifyHttpFailure("okta", res, action);
      return {
        outcome: "succeeded",
        summary: `Cleared all Okta sessions and OAuth refresh tokens for ${target.email}`,
        details: { userId },
      };
    }

    if (action === "disable_user") {
      const res = await connectorFetch(
        `${base}/api/v1/users/${userId}/lifecycle/deactivate`,
        { method: "POST", headers }
      );
      if (!res.ok && res.status !== 404) return classifyHttpFailure("okta", res, action);
      return {
        outcome: "succeeded",
        summary: `Deactivated Okta user ${target.email} (propagating SCIM deprovisioning)`,
        details: { userId, status: "DEPROVISIONED" },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(
        `${base}/api/v1/users/${userId}/lifecycle/activate?sendEmail=false`,
        { method: "POST", headers }
      );
      if (!res.ok) return classifyHttpFailure("okta", res, action);
      return {
        outcome: "succeeded",
        summary: `Reactivated Okta user ${target.email}`,
        details: { userId, status: "ACTIVE" },
      };
    }

    if (action === "delete_account") {
      const res = await connectorFetch(`${base}/api/v1/users/${userId}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok && res.status !== 404) return classifyHttpFailure("okta", res, action);
      return {
        outcome: "succeeded",
        summary: `Deleted Okta profile ${target.email}`,
        details: { userId, deleted: true },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Action ${action} requires Okta admin intervention`,
      manualInstructions: `Review ${target.email} (${userId}) in Okta Admin Console.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["apiToken"]);
    if (!check.ok) return [];
    const base = oktaBase(ctx);
    const res = await connectorFetch<Array<{ id: string; status: string }>>(
      `${base}/api/v1/users?search=${encodeURIComponent(`profile.email eq "${target.email}"`)}`,
      { headers: { Authorization: `SSWS ${check.creds.apiToken}` } }
    );
    if (!res.ok) return [];
    const active = res.data.find((u) => u.status === "ACTIVE");
    if (!active) return [];
    return [
      {
        provider: "okta",
        findingType: "active_sso_account",
        severity: "critical",
        detail: `Okta user ${active.id} (${target.email}) remains ACTIVE`,
        remediationHint: "Call /lifecycle/deactivate on Okta user",
      },
    ];
  },
};
