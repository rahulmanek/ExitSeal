import {
  classifyHttpFailure,
  connectorFetch,
  requireCredentials,
  resolveBaseUrl,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorAdapter,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorEmployeeTarget,
  ResidualAccountFinding,
} from "../types";

function slackCapabilitiesForPlan(planTier: string): ConnectorCapabilities {
  const isPaidApiTier =
    planTier === "enterprise_grid" || planTier === "business_plus";
  return {
    supportsApiDeactivate: isPaidApiTier,
    supportsSessionRevoke: planTier === "enterprise_grid",
    supportsOAuthRevoke: planTier === "enterprise_grid",
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: isPaidApiTier,
    rateLimitRps: 2,
    requiredScopes:
      planTier === "enterprise_grid"
        ? ["admin", "admin.users:write", "admin.conversations:write"]
        : ["scim"],
    licensingRequirements: "Business+ (SCIM) or Enterprise Grid (SCIM + Admin API)",
    manualFallbackReason: isPaidApiTier
      ? "Primary Workspace/Org Owners and bot users cannot be deactivated via SCIM; channel removal occurs per-channel under 2 req/s rate limit."
      : "Slack Free and Pro plans do not provide a SCIM or Admin user deactivation API. Manual UI deactivation is required.",
  };
}

export const slackConnector: ConnectorAdapter = {
  provider: "slack",
  displayName: "Slack (SCIM & Admin API)",
  category: "saas",
  defaultCapabilities: slackCapabilitiesForPlan("enterprise_grid"),

  getCapabilities(ctx) {
    return slackCapabilitiesForPlan(ctx.planTier);
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Slack SCIM/Admin token not configured" };
    }
    if (ctx.planTier === "free_pro") {
      return {
        ok: true,
        status: "degraded",
        message: "Slack Free/Pro plan lacks SCIM deactivation API; manual fallback active",
      };
    }
    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing Slack scimToken" };
    const base = resolveBaseUrl(ctx, "https://api.slack.com");
    const res = await connectorFetch(`${base}/scim/v2/Users?count=1`, {
      headers: { Authorization: `Bearer ${check.creds.scimToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Slack SCIM API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: `Connected to Slack SCIM (${ctx.planTier})`,
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    if (ctx.planTier === "free_pro" || ctx.planTier === "free" || ctx.planTier === "pro") {
      return {
        outcome: "manual_required",
        summary: `Slack ${ctx.planTier} tier has no programmatic user deactivation API`,
        manualInstructions: `Open Slack Workspace Administration -> Manage Members -> Search "${target.email}" -> Deactivate account manually.`,
        details: { planTier: ctx.planTier, apiSupported: false },
      };
    }

    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, "https://api.slack.com");
    const headers = {
      Authorization: `Bearer ${check.creds.scimToken}`,
      "Content-Type": "application/json",
    };

    let slackUserId = target.externalIdentity?.externalId;
    if (!slackUserId) {
      const lookup = await connectorFetch<{ Resources?: Array<{ id: string }> }>(
        `${base}/scim/v2/Users?filter=${encodeURIComponent(`emails.value eq "${target.email}"`)}`,
        { headers }
      );
      if (!lookup.ok) return classifyHttpFailure("slack", lookup, "scim_lookup");
      slackUserId = lookup.data.Resources?.[0]?.id;
    }

    if (!slackUserId) {
      return {
        outcome: "succeeded",
        summary: `User ${target.email} not found in Slack workspace`,
        details: { idempotent: true },
      };
    }

    if (action === "disable_user" || action === "delete_account") {
      const res = await connectorFetch<{ detail?: string }>(
        `${base}/scim/v2/Users/${encodeURIComponent(slackUserId)}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
            Operations: [{ op: "replace", value: { active: false } }],
          }),
        }
      );
      if (res.status === 403 || res.status === 400) {
        const msg = JSON.stringify(res.data);
        if (/primary_owner|owner/i.test(msg)) {
          return {
            outcome: "manual_required",
            summary: `Cannot deactivate Slack Primary Owner (${target.email}) via SCIM`,
            manualInstructions: `Transfer Slack Primary Workspace/Org Ownership away from ${target.email} in Slack Admin UI, then re-run deactivation.`,
            details: { reason: "PRIMARY_OWNER_PROTECTED", slackUserId },
          };
        }
      }
      if (!res.ok) return classifyHttpFailure("slack", res, action);
      return {
        outcome: "succeeded",
        summary: `Deactivated Slack user ${target.email} (${slackUserId}) via SCIM`,
        details: { slackUserId, active: false },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(
        `${base}/scim/v2/Users/${encodeURIComponent(slackUserId)}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
            Operations: [{ op: "replace", value: { active: true } }],
          }),
        }
      );
      if (!res.ok) return classifyHttpFailure("slack", res, action);
      return {
        outcome: "succeeded",
        summary: `Reactivated Slack user ${target.email} via SCIM`,
        details: { slackUserId, active: true },
      };
    }

    if (action === "update_groups_mover") {
      const botToken =
        typeof ctx.credentials?.adminBotToken === "string"
          ? ctx.credentials.adminBotToken
          : check.creds.scimToken;
      const removed = target.moverGroups?.removeChannels ?? [];
      const added = target.moverGroups?.addChannels ?? [];

      for (const channelId of removed) {
        await connectorFetch(`${base}/api/conversations.kick`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${botToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ channel: channelId, user: slackUserId }),
        });
      }
      for (const channelId of added) {
        await connectorFetch(`${base}/api/conversations.invite`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${botToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ channel: channelId, users: slackUserId }),
        });
      }
      return {
        outcome: "succeeded",
        summary: `Updated Slack channels for mover ${target.email} (-${removed.length}/+${added.length})`,
        details: { removed, added },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Slack action ${action} requires manual handling`,
      manualInstructions: `Review ${target.email} in Slack Admin Dashboard.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    if (ctx.planTier === "free_pro" || !ctx.credentials) return [];
    const check = requireCredentials(ctx, ["scimToken"]);
    if (!check.ok) return [];
    const base = resolveBaseUrl(ctx, "https://api.slack.com");
    const lookup = await connectorFetch<{
      Resources?: Array<{ id: string; active?: boolean }>;
    }>(
      `${base}/scim/v2/Users?filter=${encodeURIComponent(`emails.value eq "${target.email}"`)}`,
      { headers: { Authorization: `Bearer ${check.creds.scimToken}` } }
    );
    if (!lookup.ok) return [];
    const activeUser = lookup.data.Resources?.find((u) => u.active === true);
    if (!activeUser) return [];
    return [
      {
        provider: "slack",
        findingType: "active_slack_account",
        severity: "critical",
        detail: `Slack account ${activeUser.id} for ${target.email} is still active`,
        remediationHint: "Deactivate Slack SCIM account or transfer Primary Ownership if blocked",
      },
    ];
  },
};
