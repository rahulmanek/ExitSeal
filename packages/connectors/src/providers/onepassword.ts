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

export const onepasswordConnector: ConnectorAdapter = {
  provider: "onepassword",
  displayName: "1Password Business (SCIM Bridge)",
  category: "vault",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: ["scim_bearer"],
    manualFallbackReason:
      "1Password SCIM Bridge suspends users only; permanent account deletion and vault recovery require a 1Password Owner in the web console.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "1Password SCIM Bridge URL/token not configured" };
    }
    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing 1Password scimToken" };
    const base = resolveBaseUrl(ctx, String(ctx.config.scimBridgeUrl ?? "https://scim.1password.local"));
    const res = await connectorFetch(`${base}/scim/Users?count=1`, {
      headers: { Authorization: `Bearer ${check.creds.scimToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `1Password SCIM Bridge returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to 1Password SCIM Bridge",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    if (action === "delete_account") {
      return {
        outcome: "manual_required",
        summary: "1Password SCIM Bridge cannot permanently delete users",
        manualInstructions: `SCIM Bridge suspended ${target.email}. Permanent deletion and private vault recovery must be executed manually by a 1Password Owner in 1Password.com -> People.`,
        details: { scimSuspendOnly: true },
      };
    }

    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, String(ctx.config.scimBridgeUrl ?? "https://scim.1password.local"));
    const headers = {
      Authorization: `Bearer ${check.creds.scimToken}`,
      "Content-Type": "application/json",
    };

    let opId = target.externalIdentity?.externalId;
    if (!opId) {
      const lookup = await connectorFetch<{ Resources?: Array<{ id: string }> }>(
        `${base}/scim/Users?filter=${encodeURIComponent(`userName eq "${target.email}"`)}`,
        { headers }
      );
      if (!lookup.ok) return classifyHttpFailure("onepassword", lookup, "lookup_user");
      opId = lookup.data.Resources?.[0]?.id;
    }

    if (!opId) {
      return {
        outcome: "succeeded",
        summary: `1Password user ${target.email} not found`,
        details: { idempotent: true },
      };
    }

    if (action === "disable_user") {
      const res = await connectorFetch(`${base}/scim/Users/${encodeURIComponent(opId)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
          Operations: [{ op: "replace", value: { active: false } }],
        }),
      });
      if (!res.ok) return classifyHttpFailure("onepassword", res, action);
      return {
        outcome: "succeeded",
        summary: `Suspended 1Password vault access for ${target.email} via SCIM Bridge`,
        details: { opId, suspended: true },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(`${base}/scim/Users/${encodeURIComponent(opId)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
          Operations: [{ op: "replace", value: { active: true } }],
        }),
      });
      if (!res.ok) return classifyHttpFailure("onepassword", res, action);
      return {
        outcome: "succeeded",
        summary: `Re-enabled 1Password access for ${target.email}`,
        details: { opId, active: true },
      };
    }

    return {
      outcome: "manual_required",
      summary: `1Password action ${action} requires manual Owner action`,
      manualInstructions: `Review ${target.email} in 1Password Admin Console.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return [];
    const base = resolveBaseUrl(ctx, String(ctx.config.scimBridgeUrl ?? "https://scim.1password.local"));
    const lookup = await connectorFetch<{
      Resources?: Array<{ id: string; active?: boolean }>;
    }>(
      `${base}/scim/Users?filter=${encodeURIComponent(`userName eq "${target.email}"`)}`,
      { headers: { Authorization: `Bearer ${check.creds.scimToken}` } }
    );
    if (!lookup.ok) return [];
    const active = lookup.data.Resources?.find((u) => u.active === true);
    if (!active) return [];
    return [
      {
        provider: "onepassword",
        findingType: "active_vault_user",
        severity: "critical",
        detail: `1Password user ${active.id} (${target.email}) is still active`,
        remediationHint: "Suspend via 1Password SCIM Bridge immediately",
      },
    ];
  },
};
