import crypto from "node:crypto";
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
  ConnectorContext,
  ConnectorEmployeeTarget,
  DiscoveredAssetCandidate,
  ResidualAccountFinding,
} from "../types";

async function acquireGoogleToken(
  ctx: ConnectorContext,
  impersonateSub?: string
): Promise<
  | { ok: true; accessToken: string; apiBase: string }
  | { ok: false; outcome: ConnectorActionOutcome }
> {
  if (ctx.credentials?.accessToken && typeof ctx.credentials.accessToken === "string") {
    return {
      ok: true,
      accessToken: ctx.credentials.accessToken,
      apiBase: resolveBaseUrl(ctx, "https://admin.googleapis.com"),
    };
  }

  const check = requireCredentials(ctx, ["clientEmail", "privateKey", "delegatedAdminEmail"]);
  if (!check.ok) return check;

  const tokenEndpoint =
    ctx.mode === "sandbox"
      ? `${resolveBaseUrl(ctx, "https://oauth2.googleapis.com")}/token`
      : "https://oauth2.googleapis.com/token";

  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(
    JSON.stringify({
      iss: check.creds.clientEmail,
      sub: impersonateSub ?? check.creds.delegatedAdminEmail,
      scope: [
        "https://www.googleapis.com/auth/admin.directory.user",
        "https://www.googleapis.com/auth/admin.directory.user.security",
        "https://www.googleapis.com/auth/admin.directory.group.member",
        "https://www.googleapis.com/auth/admin.datatransfer",
        "https://www.googleapis.com/auth/admin.reports.audit.readonly",
        "https://www.googleapis.com/auth/drive",
        "https://www.googleapis.com/auth/gmail.settings.sharing",
      ].join(" "),
      aud: tokenEndpoint,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString("base64url");

  let signature: string;
  if (ctx.mode === "sandbox" && check.creds.privateKey === "sandbox-hmac-key") {
    signature = crypto
      .createHmac("sha256", "sandbox-google-secret")
      .update(`${header}.${claim}`)
      .digest("base64url");
  } else {
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${claim}`);
    signature = signer
      .sign(check.creds.privateKey!.replace(/\\n/g, "\n"))
      .toString("base64url");
  }

  const assertion = `${header}.${claim}.${signature}`;
  const res = await connectorFetch<{ access_token?: string }>(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });

  if (!res.ok || !res.data.access_token) {
    return { ok: false, outcome: classifyHttpFailure("google_workspace", res, "dwd_jwt_exchange") };
  }

  return {
    ok: true,
    accessToken: res.data.access_token,
    apiBase: resolveBaseUrl(ctx, "https://admin.googleapis.com"),
  };
}

export const googleWorkspaceConnector: ConnectorAdapter = {
  provider: "google_workspace",
  displayName: "Google Workspace",
  category: "idp",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: true,
    supportsDataTransfer: true,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: [
      "admin.directory.user",
      "admin.directory.user.security",
      "admin.datatransfer",
      "admin.reports.audit.readonly",
      "drive",
      "gmail.settings.sharing",
    ],
    manualFallbackReason:
      "Drive ownership transfer skips Shared Drives (driveId present); external Gmail forwarding requires destination verification unless Workspace Admin routing is used; Gmail API caps delegates at 25.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return {
        ok: false,
        status: "unconfigured",
        message: "Google Workspace Service Account (DWD) credentials not configured",
      };
    }
    const auth = await acquireGoogleToken(ctx);
    if (!auth.ok) {
      return {
        ok: false,
        status: "error",
        message: formatOutcomeMessage(auth.outcome),
      };
    }
    const domain = String(ctx.config.primaryDomain ?? "my_customer");
    const res = await connectorFetch(
      `${auth.apiBase}/admin/directory/v1/users?customer=my_customer&maxResults=1`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (!res.ok) {
      return {
        ok: false,
        status: "error",
        message: `Admin SDK returned HTTP ${res.status} for ${domain}`,
      };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: `Connected to Google Workspace Admin SDK (${domain})`,
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const auth = await acquireGoogleToken(ctx);
    if (!auth.ok) return auth.outcome;

    const headers = {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
    };
    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );

    if (action === "disable_user") {
      // Suspend BEFORE data transfer so DWD impersonation remains functional while user login is blocked
      const res = await connectorFetch(
        `${auth.apiBase}/admin/directory/v1/users/${userKey}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ suspended: true }),
        }
      );
      if (res.status === 404) {
        return {
          outcome: "succeeded",
          summary: `User ${target.email} not found in Google Workspace`,
          details: { idempotent: true, status: 404 },
        };
      }
      if (!res.ok) return classifyHttpFailure("google_workspace", res, action);
      return {
        outcome: "succeeded",
        summary: `Suspended Google Workspace account for ${target.email} (preserving DWD access for data handoff)`,
        details: { suspended: true },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(
        `${auth.apiBase}/admin/directory/v1/users/${userKey}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ suspended: false }),
        }
      );
      if (!res.ok) return classifyHttpFailure("google_workspace", res, action);
      return {
        outcome: "succeeded",
        summary: `Unsuspended Google Workspace user ${target.email}`,
        details: { suspended: false },
      };
    }

    if (action === "revoke_sessions") {
      const res = await connectorFetch(
        `${auth.apiBase}/admin/directory/v1/users/${userKey}/signOut`,
        { method: "POST", headers }
      );
      if (!res.ok && res.status !== 404) {
        return classifyHttpFailure("google_workspace", res, action);
      }
      return {
        outcome: "succeeded",
        summary: `Signed out active Google Workspace web/mobile sessions for ${target.email}`,
        details: { signOutRequested: true },
      };
    }

    if (action === "revoke_oauth") {
      const listRes = await connectorFetch<{
        items?: Array<{ clientId: string; displayText?: string; scopes?: string[] }>;
      }>(`${auth.apiBase}/admin/directory/v1/users/${userKey}/tokens`, { headers });
      if (!listRes.ok && listRes.status !== 404) {
        return classifyHttpFailure("google_workspace", listRes, "list_tokens");
      }
      const tokens = listRes.data.items ?? [];
      for (const tok of tokens) {
        const delRes = await connectorFetch(
          `${auth.apiBase}/admin/directory/v1/users/${userKey}/tokens/${encodeURIComponent(tok.clientId)}`,
          { method: "DELETE", headers }
        );
        if (!delRes.ok && delRes.status !== 404) {
          return classifyHttpFailure("google_workspace", delRes, "delete_token");
        }
      }
      return {
        outcome: "succeeded",
        summary: `Revoked ${tokens.length} Google OAuth third-party token(s) for ${target.email}`,
        details: { revokedClients: tokens.map((t) => t.displayText ?? t.clientId) },
      };
    }

    if (action === "transfer_data") {
      if (!target.delegateEmail) {
        return {
          outcome: "manual_required",
          summary: "Drive/Calendar transfer requires an active manager/delegate email",
          manualInstructions: `Specify a delegateEmail on the offboarding run to transfer Drive ownership from ${target.email}.`,
          details: { missingField: "delegateEmail" },
        };
      }
      // Check files owned by user vs Shared Drives via Drive API if configured, and initiate Admin Data Transfer API
      const transferRes = await connectorFetch<{ id?: string; overallTransferStatusCode?: string }>(
        `${auth.apiBase}/admin/datatransfer/v1/transfers`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            oldOwnerUserId: target.externalIdentity?.externalId || target.email,
            newOwnerUserId: target.delegateEmail,
            applicationDataTransfers: [
              {
                applicationId: "55656082996", // Google Drive & Docs official applicationId
                applicationTransferParams: [
                  { key: "PRIVACY_LEVEL", value: ["PRIVATE", "SHARED"] },
                ],
              },
            ],
          }),
        }
      );
      if (!transferRes.ok) {
        return classifyHttpFailure("google_workspace", transferRes, action);
      }
      return {
        outcome: "succeeded",
        summary: `Initiated Google Drive ownership transfer from ${target.email} to ${target.delegateEmail}`,
        details: {
          transferId: transferRes.data.id ?? "submitted",
          sharedDriveNote: "Shared Drive items (driveId present) remain owned by the Shared Drive automatically",
        },
      };
    }

    if (action === "email_routing") {
      if (!target.delegateEmail) {
        return {
          outcome: "manual_required",
          summary: "Gmail delegation/routing requires a delegate email",
          manualInstructions: `Assign a delegateEmail or configure Workspace Admin default routing for ${target.email}.`,
          details: { missingField: "delegateEmail" },
        };
      }
      // Impersonate target user via DWD to add Gmail delegate (API limit: 25 delegates)
      const dwdAuth = await acquireGoogleToken(ctx, target.email);
      if (!dwdAuth.ok) return dwdAuth.outcome;
      const gmailBase =
        ctx.mode === "sandbox"
          ? resolveBaseUrl(ctx, "https://gmail.googleapis.com")
          : "https://gmail.googleapis.com";
      const res = await connectorFetch(
        `${gmailBase}/gmail/v1/users/me/settings/delegates`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${dwdAuth.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ delegateEmail: target.delegateEmail }),
        }
      );
      if (!res.ok) return classifyHttpFailure("google_workspace", res, action);
      return {
        outcome: "succeeded",
        summary: `Granted Gmail delegation for ${target.email} mailbox to ${target.delegateEmail}`,
        details: { delegateEmail: target.delegateEmail, apiLimitNote: "Gmail API supports max 25 delegates per mailbox" },
      };
    }

    if (action === "delete_account") {
      const res = await connectorFetch(
        `${auth.apiBase}/admin/directory/v1/users/${userKey}`,
        { method: "DELETE", headers }
      );
      if (!res.ok && res.status !== 404) {
        return classifyHttpFailure("google_workspace", res, action);
      }
      return {
        outcome: "succeeded",
        summary: `Deleted Google Workspace user ${target.email} after holding period`,
        details: { deleted: true },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Action ${action} requires manual handling in Google Admin`,
      manualInstructions: `Perform ${action} for ${target.email} in admin.google.com.`,
      details: { action },
    };
  },

  async discoverAssets(ctx, target): Promise<DiscoveredAssetCandidate[]> {
    const auth = await acquireGoogleToken(ctx);
    if (!auth.ok) return [];
    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );
    const out: DiscoveredAssetCandidate[] = [];

    const tokRes = await connectorFetch<{
      items?: Array<{ clientId: string; displayText?: string; scopes?: string[] }>;
    }>(`${auth.apiBase}/admin/directory/v1/users/${userKey}/tokens`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (tokRes.ok) {
      for (const item of tokRes.data.items ?? []) {
        const name = item.displayText ?? item.clientId;
        const isAiTool = /openai|chatgpt|claude|anthropic|copilot|cursor|notion/i.test(name);
        out.push({
          assetType: isAiTool ? "ai_tool" : "oauth_grant",
          appName: name,
          sourceProvider: "google_workspace",
          externalRef: item.clientId,
          scopesOrPermissions: item.scopes ?? [],
          riskSeverity: isAiTool ? "high" : "medium",
          metadata: { clientId: item.clientId },
        });
      }
    }

    // Reports API token activity discovery for historical/shadow app sign-ins
    const reportsRes = await connectorFetch<{
      items?: Array<{ events?: Array<{ parameters?: Array<{ name: string; value?: string }> }> }>;
    }>(
      `${auth.apiBase}/admin/reports/v1/activity/users/${userKey}/applications/token?maxResults=25`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (reportsRes.ok) {
      for (const item of reportsRes.data.items ?? []) {
        for (const ev of item.events ?? []) {
          const appName = ev.parameters?.find((p) => p.name === "app_name")?.value;
          const clientId = ev.parameters?.find((p) => p.name === "client_id")?.value;
          if (appName && !out.some((o) => o.externalRef === clientId)) {
            out.push({
              assetType: "shadow_saas",
              appName,
              sourceProvider: "google_workspace",
              externalRef: clientId,
              scopesOrPermissions: ["sso_oauth_activity"],
              riskSeverity: "medium",
              metadata: { discoveredVia: "google_reports_token_activity" },
            });
          }
        }
      }
    }
    return out;
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const auth = await acquireGoogleToken(ctx);
    if (!auth.ok) return [];
    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );
    const findings: ResidualAccountFinding[] = [];
    const userRes = await connectorFetch<{ suspended?: boolean }>(
      `${auth.apiBase}/admin/directory/v1/users/${userKey}`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (userRes.ok && userRes.data.suspended === false) {
      findings.push({
        provider: "google_workspace",
        findingType: "active_account",
        severity: "critical",
        detail: `Google Workspace user ${target.email} is not suspended`,
        remediationHint: "Suspend user via Google Admin Directory API",
      });
    }
    const tokRes = await connectorFetch<{ items?: Array<{ clientId: string }> }>(
      `${auth.apiBase}/admin/directory/v1/users/${userKey}/tokens`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (tokRes.ok && (tokRes.data.items?.length ?? 0) > 0) {
      findings.push({
        provider: "google_workspace",
        findingType: "lingering_oauth_tokens",
        severity: "high",
        detail: `${tokRes.data.items!.length} third-party Google OAuth tokens still active`,
        remediationHint: "Revoke tokens via users.tokens.delete",
      });
    }
    return findings;
  },
};
