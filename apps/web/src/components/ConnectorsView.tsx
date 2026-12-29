"use client";

import React, { useState } from "react";
import { AlertCircle, CheckCircle2, PlugZap, Settings2, TestTube2 } from "lucide-react";
import { StatusPill } from "./OverviewAndRunsView";
import type { IntegrationRow } from "./types";

const CREDENTIAL_FIELDS: Record<string, Array<{ key: string; label: string; placeholder: string }>> = {
  entra_id: [
    { key: "tenantDirectoryId", label: "Entra Tenant / Directory ID", placeholder: "xxxxxxxx-xxxx-..." },
    { key: "clientId", label: "App Client ID", placeholder: "xxxxxxxx-xxxx-..." },
    { key: "clientSecret", label: "App Client Secret", placeholder: "Enter secret..." },
  ],
  google_workspace: [
    { key: "clientEmail", label: "Service Account Email", placeholder: "exitseal-sa@proj.iam.gserviceaccount.com" },
    { key: "privateKey", label: "Service Account Private Key (or sandbox-hmac-key)", placeholder: "-----BEGIN PRIVATE KEY-----..." },
    { key: "delegatedAdminEmail", label: "Delegated Super Admin Email", placeholder: "admin@company.io" },
  ],
  okta: [{ key: "apiToken", label: "Okta API Token (SSWS)", placeholder: "00..." }],
  slack: [{ key: "scimToken", label: "Slack SCIM / Enterprise Token", placeholder: "xoxp-..." }],
  github: [{ key: "token", label: "GitHub Org Admin / App Token", placeholder: "ghp_... / ghs_..." }],
  gitlab: [{ key: "token", label: "GitLab Admin Private Token", placeholder: "glpat-..." }],
  zoom: [
    { key: "accountId", label: "Zoom Account ID", placeholder: "accountId" },
    { key: "clientId", label: "S2S OAuth Client ID", placeholder: "clientId" },
    { key: "clientSecret", label: "S2S OAuth Client Secret", placeholder: "clientSecret" },
  ],
  salesforce: [{ key: "accessToken", label: "Salesforce OAuth Access Token", placeholder: "00D..." }],
  atlassian: [{ key: "apiKey", label: "Atlassian Org Admin API Key", placeholder: "ATATT..." }],
  aws_iam: [
    { key: "accessKeyId", label: "AWS IAM / STS Access Key ID", placeholder: "AKIA..." },
    { key: "secretAccessKey", label: "AWS Secret Access Key", placeholder: "Enter secret..." },
  ],
  onepassword: [{ key: "scimToken", label: "1Password SCIM Bearer Token", placeholder: "Enter token..." }],
  intune: [
    { key: "tenantDirectoryId", label: "Entra Tenant ID", placeholder: "xxxxxxxx-..." },
    { key: "clientId", label: "App Client ID", placeholder: "xxxxxxxx-..." },
    { key: "clientSecret", label: "App Client Secret", placeholder: "Enter secret..." },
  ],
  jamf: [
    { key: "clientId", label: "Jamf API Role Client ID", placeholder: "clientId" },
    { key: "clientSecret", label: "Jamf API Client Secret", placeholder: "clientSecret" },
  ],
  bamboohr: [
    { key: "apiKey", label: "BambooHR API Key", placeholder: "apiKey" },
    { key: "webhookSecret", label: "Webhook HMAC Secret", placeholder: "hmacSecret" },
  ],
  workday: [
    { key: "bearerToken", label: "Workday RaaS Bearer Token", placeholder: "token" },
    { key: "webhookSecret", label: "Webhook HMAC Secret", placeholder: "hmacSecret" },
  ],
  rippling: [{ key: "webhookSecret", label: "Rippling Webhook Secret", placeholder: "hmacSecret" }],
  slack_chatops: [
    { key: "botToken", label: "Slack Bot Token", placeholder: "xoxb-..." },
    { key: "signingSecret", label: "Slack Signing Secret", placeholder: "secret" },
  ],
  teams_chatops: [{ key: "webhookUrl", label: "Teams Incoming Webhook URL", placeholder: "https://..." }],
  jira_ticketing: [
    { key: "email", label: "Jira Service Account Email", placeholder: "bot@company.io" },
    { key: "apiToken", label: "Jira API Token", placeholder: "ATATT..." },
  ],
  servicenow: [{ key: "bearerToken", label: "ServiceNow OAuth Token", placeholder: "token" }],
};

export function ConnectorsView(props: {
  integrations: IntegrationRow[];
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [editing, setEditing] = useState<IntegrationRow | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [mode, setMode] = useState<"live" | "read_only_discovery" | "sandbox">("live");
  const [planTier, setPlanTier] = useState("standard");
  const [configText, setConfigText] = useState("{}");
  const [credsInput, setCredsInput] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testingProvider, setTestingProvider] = useState<string | null>(null);

  function openEditor(row: IntegrationRow) {
    setEditing(row);
    setEnabled(row.enabled);
    setMode(row.mode);
    setPlanTier(row.planTier);
    setConfigText(JSON.stringify(row.config ?? {}, null, 2));
    setCredsInput({});
  }

  async function saveConnector(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      const parsedConfig = JSON.parse(configText || "{}");
      const filteredCreds: Record<string, string> = {};
      for (const [k, v] of Object.entries(credsInput)) {
        if (v.trim()) filteredCreds[k] = v.trim();
      }
      const res = await fetch("/api/v1/integrations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: editing.provider,
          enabled,
          mode,
          planTier,
          config: parsedConfig,
          credentials: Object.keys(filteredCreds).length > 0 ? filteredCreds : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to save connector");
      props.onNotify(`Saved ${editing.displayName} (credentials AES-256-GCM encrypted)`);
      setEditing(null);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Save failed", true);
    } finally {
      setSaving(false);
    }
  }

  async function testConnector(provider: string) {
    setTestingProvider(provider);
    try {
      const res = await fetch(`/api/v1/integrations/${provider}/test`, { method: "POST" });
      const data = await res.json();
      props.onNotify(
        `${provider}: ${data.message}`,
        data.ok === false
      );
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Test failed", true);
    } finally {
      setTestingProvider(null);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <PlugZap className="w-5 h-5 text-emerald-400" />
          Integration Hub &amp; Real-World API Capability Matrix ({props.integrations.length})
        </h3>
        <p className="text-xs text-slate-400">
          Credentials are envelope-encrypted per tenant with AES-256-GCM and never returned to
          browser code. Unsupported API tiers fall back honestly to manual remediation tasks.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {props.integrations.map((item) => (
          <div
            key={item.provider}
            className="rounded-xl border border-slate-800 bg-[#0f1624] p-4 flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">{item.displayName}</div>
                  <div className="text-[11px] text-slate-400 uppercase tracking-wide">
                    {item.category} · Tier: {item.planTier}
                  </div>
                </div>
                <StatusPill status={item.lastStatus} />
              </div>

              <div className="flex flex-wrap gap-1 text-[10px]">
                {item.mode === "sandbox" && (
                  <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-amber-300 font-semibold">
                    LOCAL SANDBOX TARGET
                  </span>
                )}
                {item.mode === "read_only_discovery" && (
                  <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-cyan-300 font-semibold">
                    READ-ONLY DISCOVERY
                  </span>
                )}
                {item.capabilities.supportsApiDeactivate && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    Deactivate
                  </span>
                )}
                {item.capabilities.supportsOAuthRevoke && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    OAuth Revoke
                  </span>
                )}
                {item.capabilities.supportsDataTransfer && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    Data Transfer
                  </span>
                )}
                {item.capabilities.supportsDeviceWipe && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    Device Wipe/Lock
                  </span>
                )}
              </div>

              {item.capabilities.manualFallbackReason && (
                <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-2 text-[11px] text-amber-200/90 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>{item.capabilities.manualFallbackReason}</span>
                </div>
              )}

              {item.credentialsHint && (
                <div className="text-[11px] text-slate-400 font-mono">
                  Secret stored: {item.credentialsHint} (DEK v{item.credentialsKeyVersion})
                </div>
              )}
              {item.lastError && (
                <div className="text-[11px] text-rose-400">{item.lastError}</div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <span className="text-[11px] flex items-center gap-1 text-slate-400">
                {item.enabled ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    Enabled
                  </>
                ) : (
                  "Disabled"
                )}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => testConnector(item.provider)}
                  disabled={testingProvider === item.provider}
                  className="rounded-lg border border-slate-700 hover:bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 flex items-center gap-1"
                >
                  <TestTube2 className="w-3 h-3" />
                  {testingProvider === item.provider ? "Testing..." : "Test"}
                </button>
                <button
                  onClick={() => openEditor(item)}
                  className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 flex items-center gap-1"
                >
                  <Settings2 className="w-3 h-3" />
                  Configure
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={saveConnector}
            className="w-full max-w-lg rounded-2xl border border-slate-700 bg-[#0f1624] p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h3 className="text-lg font-bold text-white">
              Configure {editing.displayName}
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">Execution Mode</label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as typeof mode)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                >
                  <option value="live">Live Production API</option>
                  <option value="read_only_discovery">Read-Only Discovery Trial</option>
                  <option value="sandbox">Local Sandbox Harness (Non-Prod)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Plan / Licensing Tier</label>
                <input
                  type="text"
                  value={planTier}
                  onChange={(e) => setPlanTier(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                />
                <span className="text-[10px] text-slate-500">
                  e.g. enterprise_grid, free_pro, scim_guard, free
                </span>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enable connector in offboarding workflows
            </label>

            <div className="space-y-2.5 border-t border-slate-800 pt-3">
              <div className="text-xs font-semibold text-slate-300">
                Encrypted Credentials (leave blank to keep existing)
              </div>
              {(CREDENTIAL_FIELDS[editing.provider] ?? [
                { key: "apiToken", label: "API Token", placeholder: "Enter secret..." },
              ]).map((f) => (
                <div key={f.key}>
                  <label className="block text-[11px] text-slate-400 mb-1">{f.label}</label>
                  <input
                    type="password"
                    value={credsInput[f.key] ?? ""}
                    onChange={(e) =>
                      setCredsInput({ ...credsInput, [f.key]: e.target.value })
                    }
                    placeholder={f.placeholder}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                  />
                </div>
              ))}
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Non-Secret Config JSON (orgSlug, domain, primaryDomain, awsRegion, etc.)
              </label>
              <textarea
                rows={4}
                value={configText}
                onChange={(e) => setConfigText(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs font-mono text-slate-200"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-4 py-2 text-xs font-semibold text-slate-950"
              >
                {saving ? "Encrypting & Saving..." : "Save Encrypted Config"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
