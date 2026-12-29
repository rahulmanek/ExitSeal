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
  DiscoveredAssetCandidate,
  ResidualAccountFinding,
} from "../types";

function ghBase(ctx: ConnectorContext): string {
  return resolveBaseUrl(ctx, "https://api.github.com");
}

export const githubConnector: ConnectorAdapter = {
  provider: "github",
  displayName: "GitHub Enterprise / Org",
  category: "saas",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: true,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    supportsReactivate: true,
    rateLimitRps: 5,
    requiredScopes: ["admin:org", "members:write", "organization_personal_access_tokens:write"],
    manualFallbackReason:
      "GitHub API allows org owners to revoke Fine-Grained PATs (via GitHub App auth), NOT Classic PATs unless org PAT policy blocks Classic tokens; local git clones persist on developer laptops.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "GitHub org token not configured" };
    }
    const check = requireCredentials(ctx, ["token"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing GitHub token" };
    const org = String(ctx.config.orgSlug ?? "");
    if (!org) return { ok: false, status: "error", message: "Missing GitHub orgSlug in config" };
    const res = await connectorFetch(`${ghBase(ctx)}/orgs/${encodeURIComponent(org)}`, {
      headers: {
        Authorization: `Bearer ${check.creds.token}`,
        Accept: "application/vnd.github+json",
      },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `GitHub API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: `Connected to GitHub organization ${org}`,
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["token"]);
    if (!check.ok) return check.outcome;
    const org = String(ctx.config.orgSlug ?? "");
    if (!org) {
      return {
        outcome: "fatal_error",
        error: "GitHub connector missing orgSlug configuration",
      };
    }
    const username = target.externalIdentity?.username;
    if (!username) {
      return {
        outcome: "manual_required",
        summary: `No GitHub username mapped for ${target.email}`,
        manualInstructions: `Look up ${target.email}'s GitHub handle and remove from org "${org}" in GitHub People settings.`,
        details: { missingField: "externalIdentity.username" },
      };
    }
    const base = ghBase(ctx);
    const headers = {
      Authorization: `Bearer ${check.creds.token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    };

    if (action === "revoke_oauth") {
      // Revoke org-approved Fine-Grained PATs owned by this user
      const listRes = await connectorFetch<
        Array<{ id: number; owner?: { login?: string }; token_name?: string }>
      >(`${base}/orgs/${encodeURIComponent(org)}/personal-access-tokens?owner=${encodeURIComponent(username)}`, {
        headers,
      });
      if (listRes.status === 403 || listRes.status === 404) {
        return {
          outcome: "manual_required",
          summary: "Fine-Grained PAT revocation endpoint requires GitHub App installation permissions",
          manualInstructions: `Verify Classic PAT restrictions are enforced in GitHub Org -> Settings -> Personal access tokens, and revoke active PATs for @${username}.`,
          details: { status: listRes.status },
        };
      }
      if (!listRes.ok) return classifyHttpFailure("github", listRes, action);

      const pats = listRes.data ?? [];
      for (const pat of pats) {
        await connectorFetch(
          `${base}/orgs/${encodeURIComponent(org)}/personal-access-tokens/${pat.id}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ action: "revoke" }),
          }
        );
      }
      return {
        outcome: "succeeded",
        summary: `Revoked ${pats.length} GitHub Fine-Grained PAT(s) for @${username} (Classic PATs blocked only via org policy)`,
        details: { revokedPatIds: pats.map((p) => p.id), classicPatCaveat: true },
      };
    }

    if (action === "remove_from_org" || action === "disable_user" || action === "delete_account") {
      const res = await connectorFetch(
        `${base}/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(username)}`,
        { method: "DELETE", headers }
      );
      if (!res.ok && res.status !== 404) {
        return classifyHttpFailure("github", res, action);
      }
      return {
        outcome: "succeeded",
        summary: `Removed @${username} from GitHub org ${org} (revoking repo/team access; verify local git clones & deploy keys)`,
        details: { org, username, localClonesReminder: true },
      };
    }

    if (action === "update_groups_mover") {
      const removed = target.moverGroups?.removeGroups ?? [];
      const added = target.moverGroups?.addGroups ?? [];
      for (const team of removed) {
        await connectorFetch(
          `${base}/orgs/${encodeURIComponent(org)}/teams/${encodeURIComponent(team)}/memberships/${encodeURIComponent(username)}`,
          { method: "DELETE", headers }
        );
      }
      for (const team of added) {
        await connectorFetch(
          `${base}/orgs/${encodeURIComponent(org)}/teams/${encodeURIComponent(team)}/memberships/${encodeURIComponent(username)}`,
          { method: "PUT", headers, body: JSON.stringify({ role: "member" }) }
        );
      }
      return {
        outcome: "succeeded",
        summary: `Updated GitHub teams for @${username} (-${removed.length}/+${added.length})`,
        details: { removed, added },
      };
    }

    return {
      outcome: "manual_required",
      summary: `GitHub action ${action} requires manual review`,
      manualInstructions: `Review @${username} access in GitHub org ${org}.`,
      details: { action },
    };
  },

  async discoverAssets(ctx, target): Promise<DiscoveredAssetCandidate[]> {
    const check = requireCredentials(ctx, ["token"]);
    const org = String(ctx.config.orgSlug ?? "");
    const username = target.externalIdentity?.username;
    if (!check.ok || !org || !username) return [];
    const res = await connectorFetch<
      Array<{ id: number; token_name?: string; permissions?: Record<string, string> }>
    >(
      `${ghBase(ctx)}/orgs/${encodeURIComponent(org)}/personal-access-tokens?owner=${encodeURIComponent(username)}`,
      { headers: { Authorization: `Bearer ${check.creds.token}`, Accept: "application/vnd.github+json" } }
    );
    if (!res.ok) return [];
    return (res.data ?? []).map((pat) => ({
      assetType: "user_api_key",
      appName: `GitHub Fine-Grained PAT: ${pat.token_name ?? pat.id}`,
      sourceProvider: "github",
      externalRef: String(pat.id),
      scopesOrPermissions: Object.entries(pat.permissions ?? {}).map(
        ([k, v]) => `${k}:${v}`
      ),
      riskSeverity: "high",
    }));
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["token"]);
    const org = String(ctx.config.orgSlug ?? "");
    const username = target.externalIdentity?.username;
    if (!check.ok || !org || !username) return [];
    const res = await connectorFetch(
      `${ghBase(ctx)}/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(username)}`,
      { headers: { Authorization: `Bearer ${check.creds.token}`, Accept: "application/vnd.github+json" } }
    );
    if (res.status === 204 || res.status === 200) {
      return [
        {
          provider: "github",
          findingType: "active_org_membership",
          severity: "critical",
          detail: `GitHub handle @${username} is still a member of org ${org}`,
          remediationHint: `Remove @${username} from GitHub org ${org}`,
        },
      ];
    }
    return [];
  },
};
