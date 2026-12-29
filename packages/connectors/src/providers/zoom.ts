import {
  classifyHttpFailure,
  connectorFetch,
  formatOutcomeMessage,
  requireCredentials,
  resolveBaseUrl,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorActionOutcome,
  ConnectorAdapter,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorEmployeeTarget,
  ResidualAccountFinding,
} from "../types";

function zoomCapabilities(planTier: string): ConnectorCapabilities {
  const isPaid = planTier !== "free";
  return {
    supportsApiDeactivate: isPaid,
    supportsSessionRevoke: isPaid,
    supportsOAuthRevoke: false,
    supportsDataTransfer: isPaid,
    supportsDeviceWipe: false,
    rateLimitRps: 5,
    requiredScopes: ["user:write:admin", "user:read:admin"],
    manualFallbackReason: isPaid
      ? "Deleting users with cloud recordings/scheduled meetings requires transfer_email; Owner transfer must precede deactivation."
      : "Free Zoom accounts lack admin user deactivation APIs.",
  };
}

async function acquireZoomToken(ctx: ConnectorContext): Promise<
  | { ok: true; accessToken: string; apiBase: string }
  | { ok: false; outcome: ConnectorActionOutcome }
> {
  if (ctx.credentials?.accessToken && typeof ctx.credentials.accessToken === "string") {
    return {
      ok: true,
      accessToken: ctx.credentials.accessToken,
      apiBase: resolveBaseUrl(ctx, "https://api.zoom.us"),
    };
  }
  const check = requireCredentials(ctx, ["accountId", "clientId", "clientSecret"]);
  if (!check.ok) return check;
  const authHeader = Buffer.from(
    `${check.creds.clientId}:${check.creds.clientSecret}`
  ).toString("base64");
  const tokenUrl =
    ctx.mode === "sandbox"
      ? `${resolveBaseUrl(ctx, "https://zoom.us")}/oauth/token`
      : "https://zoom.us/oauth/token";

  const res = await connectorFetch<{ access_token?: string }>(
    `${tokenUrl}?grant_type=account_credentials&account_id=${encodeURIComponent(check.creds.accountId!)}`,
    {
      method: "POST",
      headers: { Authorization: `Basic ${authHeader}` },
    }
  );
  if (!res.ok || !res.data.access_token) {
    return { ok: false, outcome: classifyHttpFailure("zoom", res, "s2s_oauth") };
  }
  return {
    ok: true,
    accessToken: res.data.access_token,
    apiBase: resolveBaseUrl(ctx, "https://api.zoom.us"),
  };
}

export const zoomConnector: ConnectorAdapter = {
  provider: "zoom",
  displayName: "Zoom Workplace",
  category: "saas",
  defaultCapabilities: zoomCapabilities("business_enterprise"),

  getCapabilities(ctx) {
    return zoomCapabilities(ctx.planTier);
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Zoom S2S OAuth credentials not configured" };
    }
    if (ctx.planTier === "free") {
      return { ok: true, status: "degraded", message: "Free Zoom plan lacks admin deactivation API" };
    }
    const auth = await acquireZoomToken(ctx);
    if (!auth.ok) {
      return {
        ok: false,
        status: "error",
        message: formatOutcomeMessage(auth.outcome),
      };
    }
    const res = await connectorFetch(`${auth.apiBase}/v2/users?page_size=1`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Zoom API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to Zoom User Management API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    if (ctx.planTier === "free") {
      return {
        outcome: "manual_required",
        summary: "Free Zoom plan does not support User API deactivation",
        manualInstructions: `Manually unlink or deactivate ${target.email} in Zoom Account Management.`,
        details: { planTier: "free" },
      };
    }
    const auth = await acquireZoomToken(ctx);
    if (!auth.ok) return auth.outcome;
    const headers = {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
    };
    const userId = encodeURIComponent(target.externalIdentity?.externalId || target.email);

    if (action === "disable_user") {
      const res = await connectorFetch(`${auth.apiBase}/v2/users/${userId}/status`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ action: "deactivate" }),
      });
      if (res.status === 404) {
        return {
          outcome: "succeeded",
          summary: `Zoom user ${target.email} not found`,
          details: { idempotent: true },
        };
      }
      if (!res.ok) return classifyHttpFailure("zoom", res, action);
      return {
        outcome: "succeeded",
        summary: `Deactivated Zoom user ${target.email} (seat license preserved until transfer/delete)`,
        details: { status: "inactive" },
      };
    }

    if (action === "transfer_data" || action === "delete_account") {
      if (!target.delegateEmail) {
        return {
          outcome: "manual_required",
          summary: "Zoom recording & meeting transfer requires a delegateEmail",
          manualInstructions: `Provide a delegateEmail so Zoom cloud recordings and scheduled meetings for ${target.email} are transferred instead of orphaned.`,
          details: { missingField: "delegateEmail" },
        };
      }
      const modeAction = action === "delete_account" ? "delete" : "disassociate";
      const qs = new URLSearchParams({
        action: modeAction,
        transfer_email: target.delegateEmail,
        transfer_meeting: "true",
        transfer_webinar: "true",
        transfer_recording: "true",
      });
      const res = await connectorFetch(`${auth.apiBase}/v2/users/${userId}?${qs.toString()}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok && res.status !== 404) return classifyHttpFailure("zoom", res, action);
      return {
        outcome: "succeeded",
        summary: `Zoom ${modeAction} completed for ${target.email}; meetings & recordings transferred to ${target.delegateEmail}`,
        details: { action: modeAction, transferEmail: target.delegateEmail },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Zoom action ${action} requires manual review`,
      manualInstructions: `Verify Zoom user ${target.email} in Zoom Admin portal.`,
      details: { action },
    };
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    if (ctx.planTier === "free" || !ctx.credentials) return [];
    const auth = await acquireZoomToken(ctx);
    if (!auth.ok) return [];
    const userId = encodeURIComponent(target.externalIdentity?.externalId || target.email);
    const res = await connectorFetch<{ status?: string }>(
      `${auth.apiBase}/v2/users/${userId}`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (res.ok && res.data.status === "active") {
      return [
        {
          provider: "zoom",
          findingType: "active_zoom_license",
          severity: "medium",
          detail: `Zoom account for ${target.email} is still active`,
          remediationHint: "Deactivate or disassociate Zoom user and reclaim license",
        },
      ];
    }
    return [];
  },
};
