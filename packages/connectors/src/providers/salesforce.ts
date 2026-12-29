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

function sfBase(ctx: ConnectorContext): string {
  const instance =
    typeof ctx.config.instanceUrl === "string"
      ? ctx.config.instanceUrl.trim()
      : "https://example.my.salesforce.com";
  return resolveBaseUrl(ctx, instance);
}

export const salesforceConnector: ConnectorAdapter = {
  provider: "salesforce",
  displayName: "Salesforce CRM (SCIM/REST)",
  category: "saas",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: ["api", "id"],
    manualFallbackReason:
      "Salesforce never hard-deletes active Users; SCIM deactivation mangles usernames and open Opportunities/Cases require explicit owner transfer.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Salesforce OAuth credentials not configured" };
    }
    const check = requireCredentials(ctx, ["accessToken"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing Salesforce accessToken" };
    const res = await connectorFetch(`${sfBase(ctx)}/services/scim/v2/Users?count=1`, {
      headers: { Authorization: `Bearer ${check.creds.accessToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Salesforce SCIM API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to Salesforce SCIM v2 API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["accessToken"]);
    if (!check.ok) return check.outcome;
    const base = sfBase(ctx);
    const headers = {
      Authorization: `Bearer ${check.creds.accessToken}`,
      "Content-Type": "application/json",
    };

    let sfId = target.externalIdentity?.externalId;
    if (!sfId) {
      const find = await connectorFetch<{ Resources?: Array<{ id: string }> }>(
        `${base}/services/scim/v2/Users?filter=${encodeURIComponent(`emails.value eq "${target.email}"`)}`,
        { headers }
      );
      if (!find.ok) return classifyHttpFailure("salesforce", find, "lookup_user");
      sfId = find.data.Resources?.[0]?.id;
    }

    if (!sfId) {
      return {
        outcome: "succeeded",
        summary: `Salesforce user ${target.email} not found`,
        details: { idempotent: true },
      };
    }

    if (action === "disable_user" || action === "delete_account") {
      const res = await connectorFetch<{ userName?: string }>(
        `${base}/services/scim/v2/Users/${encodeURIComponent(sfId)}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
            Operations: [{ op: "replace", value: { active: false } }],
          }),
        }
      );
      if (!res.ok) return classifyHttpFailure("salesforce", res, action);
      return {
        outcome: "succeeded",
        summary: `Deactivated Salesforce user ${target.email} (${sfId}); note: open Opportunities/Accounts retain owner until reassigned`,
        details: {
          sfId,
          active: false,
          usernameAfterMangle: res.data.userName ?? null,
          requiresRecordOwnerTransferNotice: true,
        },
      };
    }

    if (action === "transfer_data") {
      return {
        outcome: "manual_required",
        summary: "Salesforce open Opportunity/Lead/Case transfer requires Mass Transfer Records",
        manualInstructions: `In Salesforce Setup -> Mass Transfer Records, transfer open Accounts, Leads, and Opportunities from ${target.email} to ${target.delegateEmail ?? "the incoming owner"}.`,
        details: { sfId, delegateEmail: target.delegateEmail ?? null },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Salesforce action ${action} requires admin review`,
      manualInstructions: `Review Salesforce user ${sfId} (${target.email}) in Setup -> Users.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["accessToken"]);
    if (!check.ok) return [];
    const base = sfBase(ctx);
    const find = await connectorFetch<{
      Resources?: Array<{ id: string; active?: boolean }>;
    }>(
      `${base}/services/scim/v2/Users?filter=${encodeURIComponent(`emails.value eq "${target.email}"`)}`,
      { headers: { Authorization: `Bearer ${check.creds.accessToken}` } }
    );
    if (!find.ok) return [];
    const active = find.data.Resources?.find((u) => u.active === true);
    if (!active) return [];
    return [
      {
        provider: "salesforce",
        findingType: "active_crm_license",
        severity: "high",
        detail: `Salesforce user ${active.id} (${target.email}) is still active`,
        remediationHint: "Deactivate Salesforce user via SCIM PATCH active=false",
      },
    ];
  },
};
