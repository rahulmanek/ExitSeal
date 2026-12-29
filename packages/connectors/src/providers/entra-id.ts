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
  DiscoveredAssetCandidate,
  ResidualAccountFinding,
} from "../types";

async function acquireEntraToken(ctx: ConnectorContext): Promise<
  | { ok: true; accessToken: string; graphBase: string }
  | { ok: false; outcome: ConnectorActionOutcome }
> {
  if (ctx.credentials?.accessToken && typeof ctx.credentials.accessToken === "string") {
    return {
      ok: true,
      accessToken: ctx.credentials.accessToken,
      graphBase: resolveBaseUrl(ctx, "https://graph.microsoft.com"),
    };
  }

  const check = requireCredentials(ctx, ["tenantDirectoryId", "clientId", "clientSecret"]);
  if (!check.ok) return check;

  const tokenBase =
    typeof ctx.config.tokenBaseUrl === "string" && ctx.config.tokenBaseUrl.trim()
      ? ctx.config.tokenBaseUrl.trim().replace(/\/+$/, "")
      : ctx.mode === "sandbox"
        ? resolveBaseUrl(ctx, "https://login.microsoftonline.com")
        : "https://login.microsoftonline.com";

  const tokenUrl = `${tokenBase}/${encodeURIComponent(check.creds.tenantDirectoryId!)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: check.creds.clientId!,
    client_secret: check.creds.clientSecret!,
    grant_type: "client_credentials",
    scope: "https://graph.microsoft.com/.default",
  });

  const res = await connectorFetch<{ access_token?: string }>(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok || !res.data.access_token) {
    return { ok: false, outcome: classifyHttpFailure("entra_id", res, "oauth_token") };
  }

  return {
    ok: true,
    accessToken: res.data.access_token,
    graphBase: resolveBaseUrl(ctx, "https://graph.microsoft.com"),
  };
}

export const entraIdConnector: ConnectorAdapter = {
  provider: "entra_id",
  displayName: "Microsoft Entra ID / M365",
  category: "idp",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: true,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 10,
    requiredScopes: [
      "User.ReadWrite.All",
      "User.RevokeSessions.All",
      "Directory.ReadWrite.All",
      "DelegatedPermissionGrant.ReadWrite.All",
    ],
    manualFallbackReason:
      "Microsoft Graph has no endpoint to convert a mailbox to a Shared Mailbox; Exchange Online PowerShell (Set-Mailbox -Type Shared) or manual EAC action is required.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return {
        ok: false,
        status: "unconfigured",
        message: "Entra ID client credentials not configured",
      };
    }
    const auth = await acquireEntraToken(ctx);
    if (!auth.ok) {
      return {
        ok: false,
        status: "error",
        message: formatOutcomeMessage(auth.outcome),
      };
    }
    const orgRes = await connectorFetch<{ value?: Array<{ displayName?: string }> }>(
      `${auth.graphBase}/v1.0/organization`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (!orgRes.ok) {
      return {
        ok: false,
        status: "error",
        message: `Graph API returned HTTP ${orgRes.status}`,
      };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: `Connected to Entra ID (${orgRes.data.value?.[0]?.displayName ?? "tenant verified"})`,
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    if (action === "email_routing") {
      return {
        outcome: "manual_required",
        summary: "Exchange Shared Mailbox conversion requires Exchange Online PowerShell",
        manualInstructions: `Microsoft Graph does not expose mailbox-type conversion. Run in Exchange Online PowerShell:\nSet-Mailbox -Identity "${target.email}" -Type Shared${target.delegateEmail ? `\nAdd-MailboxPermission -Identity "${target.email}" -User "${target.delegateEmail}" -AccessRights FullAccess` : ""}`,
        details: { unsupportedInGraphApi: true, targetEmail: target.email },
      };
    }

    const auth = await acquireEntraToken(ctx);
    if (!auth.ok) return auth.outcome;

    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );
    const headers = {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
    };

    if (action === "disable_user") {
      const res = await connectorFetch(`${auth.graphBase}/v1.0/users/${userKey}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ accountEnabled: false }),
      });
      if (res.status === 404) {
        return {
          outcome: "succeeded",
          summary: `User ${target.email} not found in Entra ID (already absent)`,
          details: { idempotent: true, status: 404 },
        };
      }
      if (!res.ok) return classifyHttpFailure("entra_id", res, action);
      return {
        outcome: "succeeded",
        summary: `Disabled Entra ID sign-in (accountEnabled=false) for ${target.email}`,
        details: { userKey: target.email, accountEnabled: false },
      };
    }

    if (action === "reactivate_user") {
      const res = await connectorFetch(`${auth.graphBase}/v1.0/users/${userKey}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ accountEnabled: true }),
      });
      if (!res.ok) return classifyHttpFailure("entra_id", res, action);
      return {
        outcome: "succeeded",
        summary: `Re-enabled Entra ID account for ${target.email}`,
        details: { accountEnabled: true },
      };
    }

    if (action === "revoke_sessions") {
      const res = await connectorFetch(
        `${auth.graphBase}/v1.0/users/${userKey}/revokeSignInSessions`,
        { method: "POST", headers }
      );
      if (!res.ok && res.status !== 404) {
        return classifyHttpFailure("entra_id", res, action);
      }
      return {
        outcome: "succeeded",
        summary: `Revoked Entra ID refresh tokens & sessions for ${target.email}`,
        details: { caeNotice: "Short-lived JWT access tokens expire naturally unless Continuous Access Evaluation (CAE) is enabled" },
      };
    }

    if (action === "remove_licenses") {
      const licRes = await connectorFetch<{ value?: Array<{ skuId: string }> }>(
        `${auth.graphBase}/v1.0/users/${userKey}/licenseDetails`,
        { headers }
      );
      if (!licRes.ok && licRes.status !== 404) {
        return classifyHttpFailure("entra_id", licRes, action);
      }
      const skuIds = (licRes.data.value ?? []).map((l) => l.skuId);
      if (skuIds.length > 0) {
        const assignRes = await connectorFetch(
          `${auth.graphBase}/v1.0/users/${userKey}/assignLicense`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ addLicenses: [], removeLicenses: skuIds }),
          }
        );
        if (!assignRes.ok) return classifyHttpFailure("entra_id", assignRes, action);
      }
      return {
        outcome: "succeeded",
        summary: `Removed ${skuIds.length} M365 license(s) from ${target.email}`,
        details: { removedSkuIds: skuIds },
      };
    }

    if (action === "revoke_oauth") {
      const grantsRes = await connectorFetch<{
        value?: Array<{ id: string; clientId?: string; scope?: string }>;
      }>(`${auth.graphBase}/v1.0/users/${userKey}/oauth2PermissionGrants`, { headers });
      if (!grantsRes.ok && grantsRes.status !== 404) {
        return classifyHttpFailure("entra_id", grantsRes, action);
      }
      const grants = grantsRes.data.value ?? [];
      for (const grant of grants) {
        const delRes = await connectorFetch(
          `${auth.graphBase}/v1.0/oauth2PermissionGrants/${encodeURIComponent(grant.id)}`,
          { method: "DELETE", headers }
        );
        if (!delRes.ok && delRes.status !== 404) {
          return classifyHttpFailure("entra_id", delRes, "delete_oauth2PermissionGrant");
        }
      }
      return {
        outcome: "succeeded",
        summary: `Revoked ${grants.length} Entra ID delegated OAuth grant(s) for ${target.email}`,
        details: { revokedGrantIds: grants.map((g) => g.id) },
      };
    }

    if (action === "update_groups_mover") {
      const removed = target.moverGroups?.removeGroups ?? [];
      const added = target.moverGroups?.addGroups ?? [];
      for (const gid of removed) {
        await connectorFetch(
          `${auth.graphBase}/v1.0/groups/${encodeURIComponent(gid)}/members/${userKey}/$ref`,
          { method: "DELETE", headers }
        );
      }
      for (const gid of added) {
        await connectorFetch(
          `${auth.graphBase}/v1.0/groups/${encodeURIComponent(gid)}/members/$ref`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              "@odata.id": `${auth.graphBase}/v1.0/directoryObjects/${userKey}`,
            }),
          }
        );
      }
      return {
        outcome: "succeeded",
        summary: `Updated Entra groups for mover ${target.email} (-${removed.length}/+${added.length})`,
        details: { removed, added },
      };
    }

    if (action === "delete_account") {
      const res = await connectorFetch(`${auth.graphBase}/v1.0/users/${userKey}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok && res.status !== 404) return classifyHttpFailure("entra_id", res, action);
      return {
        outcome: "succeeded",
        summary: `Deleted Entra ID user ${target.email} (moved to deleted items)`,
        details: { deleted: true },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Action ${action} not automated for Entra ID`,
      manualInstructions: `Perform ${action} manually in Microsoft Entra admin center for ${target.email}.`,
      details: { action },
    };
  },

  async discoverAssets(ctx, target): Promise<DiscoveredAssetCandidate[]> {
    const auth = await acquireEntraToken(ctx);
    if (!auth.ok) return [];
    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );
    const grantsRes = await connectorFetch<{
      value?: Array<{ id: string; clientId?: string; scope?: string; resourceId?: string }>;
    }>(`${auth.graphBase}/v1.0/users/${userKey}/oauth2PermissionGrants`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!grantsRes.ok) return [];
    return (grantsRes.data.value ?? []).map((grant) => ({
      assetType: "oauth_grant",
      appName: grant.clientId ? `Entra App ${grant.clientId}` : `Entra OAuth Grant ${grant.id}`,
      sourceProvider: "entra_id",
      externalRef: grant.id,
      scopesOrPermissions: (grant.scope ?? "").split(/\s+/).filter(Boolean),
      riskSeverity: /Mail|Files|Directory|ReadWrite/i.test(grant.scope ?? "")
        ? "high"
        : "medium",
      metadata: { resourceId: grant.resourceId },
    }));
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const auth = await acquireEntraToken(ctx);
    if (!auth.ok) return [];
    const userKey = encodeURIComponent(
      target.externalIdentity?.externalId || target.email
    );
    const userRes = await connectorFetch<{ accountEnabled?: boolean }>(
      `${auth.graphBase}/v1.0/users/${userKey}?$select=id,accountEnabled`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    const findings: ResidualAccountFinding[] = [];
    if (userRes.ok && userRes.data.accountEnabled === true) {
      findings.push({
        provider: "entra_id",
        findingType: "active_account",
        severity: "critical",
        detail: `Entra ID user ${target.email} still has accountEnabled=true`,
        remediationHint: "Disable Entra ID sign-in immediately and revoke refresh tokens",
      });
    }
    const grantsRes = await connectorFetch<{ value?: Array<{ id: string }> }>(
      `${auth.graphBase}/v1.0/users/${userKey}/oauth2PermissionGrants`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` } }
    );
    if (grantsRes.ok && (grantsRes.data.value?.length ?? 0) > 0) {
      findings.push({
        provider: "entra_id",
        findingType: "lingering_oauth_grants",
        severity: "high",
        detail: `${grantsRes.data.value!.length} Entra oauth2PermissionGrants remain active for ${target.email}`,
        remediationHint: "Run OAuth grant revocation step for Entra ID",
      });
    }
    return findings;
  },
};
