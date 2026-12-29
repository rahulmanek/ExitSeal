"use client";

import React, { useState } from "react";
import {
  HardDrive,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { StatusPill } from "./OverviewAndRunsView";
import type {
  AuditLogRow,
  DeviceRow,
  EmployeeRow,
  LegalHoldRow,
  SessionInfo,
} from "./types";

export function DevicesAndLegalHoldView(props: {
  devices: DeviceRow[];
  legalHolds: LegalHoldRow[];
  employees: EmployeeRow[];
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [trackingInputs, setTrackingInputs] = useState<Record<string, string>>({});
  const [holdEmpId, setHoldEmpId] = useState(props.employees[0]?.id ?? "");
  const [caseRef, setCaseRef] = useState("LIT-2026-0501");
  const [matterName, setMatterName] = useState("");
  const [holdReason, setHoldReason] = useState("");

  async function sendDeviceCmd(deviceId: string, command: "lock" | "wipe") {
    try {
      const res = await fetch(`/api/v1/devices/${deviceId}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Device command failed");
      const msg =
        data.outcome?.outcome === "manual_required"
          ? data.outcome.summary
          : `Device ${command} queued (${data.device?.lockState})`;
      props.onNotify(msg, data.outcome?.outcome === "manual_required");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function updateReturn(
    deviceId: string,
    returnStatus: "box_shipped" | "in_transit" | "returned_verified"
  ) {
    try {
      const res = await fetch(`/api/v1/devices/${deviceId}/return`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          returnStatus,
          trackingNumber: trackingInputs[deviceId] || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Update failed");
      props.onNotify(`Device return status -> ${returnStatus}`);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function createHold(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await fetch("/api/v1/legal-holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId: holdEmpId,
          caseReference: caseRef,
          matterName,
          reason: holdReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to place legal hold");
      props.onNotify(`Legal Hold ${caseRef} placed & custody manifest sealed`);
      setMatterName("");
      setHoldReason("");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function releaseHold(holdId: string) {
    try {
      const res = await fetch(`/api/v1/legal-holds/${holdId}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ releaseReason: "Legal counsel authorized release" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to release hold");
      props.onNotify("Legal hold released; paused deletion steps unblocked");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <HardDrive className="w-5 h-5 text-indigo-400" />
          Endpoint MDM &amp; Hardware Return Custody ({props.devices.length})
        </h3>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {props.devices.map((d) => (
            <div
              key={d.id}
              className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3"
            >
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {d.hostname} · {d.model}
                  </div>
                  <div className="text-xs text-slate-400 font-mono">
                    Serial: {d.serialNumber} · MDM: {d.mdmProvider.toUpperCase()} ·{" "}
                    {d.employee?.email ?? "Unassigned"}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <StatusPill status={d.lockState} />
                  <StatusPill status={d.returnStatus} />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => sendDeviceCmd(d.id, "lock")}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-xs font-semibold text-amber-300"
                >
                  Remote Lock
                </button>
                <button
                  onClick={() => sendDeviceCmd(d.id, "wipe")}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 px-2.5 py-1 text-xs font-semibold text-rose-300"
                >
                  Remote Wipe
                </button>
                <input
                  type="text"
                  placeholder="Return tracking #"
                  value={trackingInputs[d.id] ?? d.returnTrackingNumber ?? ""}
                  onChange={(e) =>
                    setTrackingInputs({ ...trackingInputs, [d.id]: e.target.value })
                  }
                  className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white flex-1 min-w-[140px]"
                />
                <button
                  onClick={() => updateReturn(d.id, "returned_verified")}
                  className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 px-2.5 py-1 text-xs font-semibold text-emerald-300"
                >
                  Verify Return
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Scale className="w-5 h-5 text-amber-400" />
          Legal Hold &amp; Chain-of-Custody Vault ({props.legalHolds.length})
        </h3>

        <form
          onSubmit={createHold}
          className="grid grid-cols-1 md:grid-cols-5 gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 items-end"
        >
          <select
            value={holdEmpId}
            onChange={(e) => setHoldEmpId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          >
            {props.employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.fullName}
              </option>
            ))}
          </select>
          <input
            required
            value={caseRef}
            onChange={(e) => setCaseRef(e.target.value)}
            placeholder="Case Ref (LIT-2026-...)"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <input
            required
            value={matterName}
            onChange={(e) => setMatterName(e.target.value)}
            placeholder="Matter Name"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <input
            required
            value={holdReason}
            onChange={(e) => setHoldReason(e.target.value)}
            placeholder="Preservation scope / reason"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            className="rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            Place Legal Hold
          </button>
        </form>

        <div className="space-y-3">
          {props.legalHolds.map((h) => (
            <div
              key={h.id}
              className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {h.caseReference} — {h.matterName}
                  </div>
                  <div className="text-xs text-slate-400">
                    Custodian: {h.custodianEmail} · {h.reason}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill status={h.status} />
                  {h.status === "active" && (
                    <button
                      onClick={() => releaseHold(h.id)}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-1 text-xs font-semibold text-emerald-300"
                    >
                      Release Hold
                    </button>
                  )}
                </div>
              </div>
              {h.exportManifest?.sha256Checksum && (
                <div className="text-[11px] font-mono text-slate-400">
                  Archive: {h.exportManifest.archiveLocation} · SHA-256:{" "}
                  {h.exportManifest.sha256Checksum.slice(0, 24)}…
                </div>
              )}
              <div className="space-y-1 pt-1">
                {h.chainOfCustody.map((c, idx) => (
                  <div key={idx} className="text-[11px] text-slate-400 font-mono">
                    [{c.timestamp}] {c.action} by {c.actor}
                    {c.notes ? ` — ${c.notes}` : ""}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function AuditAndSecurityView(props: {
  session: SessionInfo;
  auditLogs: AuditLogRow[];
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [verifyResult, setVerifyResult] = useState<{
    valid: boolean;
    checkedCount: number;
    latestSequence: number;
    latestHash: string;
    reason: string | null;
  } | null>(null);
  const [apiKeys, setApiKeys] = useState<
    Array<{ id: string; name: string; keyPrefix: string; role: string; revokedAt: string | null }>
  >([]);
  const [loadedSecurity, setLoadedSecurity] = useState(false);
  const [newKeyName, setNewKeyName] = useState("CI ExitSeal Automation");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [ipText, setIpText] = useState(props.session.activeTenant.ipAllowlist.join(", "));
  const [requireMfa, setRequireMfa] = useState(props.session.activeTenant.requireAdminMfa);
  const [breakGlass, setBreakGlass] = useState(props.session.activeTenant.breakGlassEnabled);
  const [holdingDays, setHoldingDays] = useState(
    props.session.activeTenant.defaultHoldingPeriodDays
  );
  const [campaigns, setCampaigns] = useState<
    Array<{
      id: string;
      name: string;
      status: string;
      dueAt: string;
      items: Array<{
        id: string;
        employeeEmail: string;
        appName: string;
        role: string;
        decision: string;
      }>;
    }>
  >([]);
  const [campaignName, setCampaignName] = useState("Q1 Privileged SaaS Access Review");
  const [mfaSetup, setMfaSetup] = useState<{
    secret: string;
    qrDataUrl: string;
  } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBackupCodes, setMfaBackupCodes] = useState<string[] | null>(null);

  React.useEffect(() => {
    if (loadedSecurity) return;
    Promise.all([fetch("/api/v1/security"), fetch("/api/v1/access-reviews")])
      .then(async ([secRes, revRes]) => {
        if (secRes.ok) {
          const d = await secRes.json();
          if (d.apiKeys) setApiKeys(d.apiKeys);
        }
        if (revRes.ok) {
          const r = await revRes.json();
          if (r.campaigns) setCampaigns(r.campaigns);
        }
        setLoadedSecurity(true);
      })
      .catch(() => {});
  }, [loadedSecurity]);

  async function startMfaSetup() {
    try {
      const res = await fetch("/api/auth/mfa/enroll", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to initialize MFA");
      setMfaSetup({ secret: data.secret, qrDataUrl: data.qrDataUrl });
      setMfaBackupCodes(null);
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function confirmMfaSetup(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await fetch("/api/auth/mfa/enroll", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Invalid TOTP code");
      setMfaBackupCodes(data.backupCodes ?? []);
      setMfaSetup(null);
      setMfaCode("");
      props.onNotify("Personal TOTP MFA enrolled! Save your recovery codes.");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function createReviewCampaign() {
    try {
      const res = await fetch("/api/v1/access-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_campaign", name: campaignName, dueInDays: 14 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create campaign");
      setLoadedSecurity(false);
      props.onNotify("Launched access review campaign");
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function decideReviewItem(campaignId: string, itemId: string, decision: "keep" | "revoke") {
    try {
      const res = await fetch("/api/v1/access-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decide_item", campaignId, itemId, decision }),
      });
      if (!res.ok) throw new Error("Failed to record decision");
      setLoadedSecurity(false);
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function verifyLedger() {
    try {
      const res = await fetch("/api/v1/audit/verify");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Verify failed");
      setVerifyResult(data);
      props.onNotify(
        data.valid
          ? `Cryptographic chain intact (${data.checkedCount} signed records)`
          : `TAMPER DETECTED: ${data.reason}`,
        !data.valid
      );
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function saveSecurityPolicy(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await fetch("/api/v1/security", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ipAllowlist: ipText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          requireAdminMfa: requireMfa,
          breakGlassEnabled: breakGlass,
          defaultHoldingPeriodDays: holdingDays,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update policy");
      props.onNotify("Updated tenant security policy");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function rotateDek() {
    try {
      const res = await fetch("/api/v1/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate_dek" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "DEK rotation failed");
      props.onNotify(
        `Rotated Tenant DEK to v${data.newKeyVersion} (${data.reencryptedIntegrations} connector secrets re-encrypted)`
      );
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function createKey() {
    try {
      const res = await fetch("/api/v1/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_api_key",
          name: newKeyName,
          role: "OPERATOR",
          scopes: ["exitseal:write", "audit:read"],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create API key");
      setRevealedKey(data.rawKey);
      setLoadedSecurity(false);
      props.onNotify("Created tenant API key (copy now — shown once)");
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function revokeKey(keyId: string) {
    try {
      await fetch("/api/v1/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke_api_key", keyId }),
      });
      setLoadedSecurity(false);
      props.onNotify("API key revoked");
    } catch {}
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={saveSecurityPolicy}
          className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-400" />
              Zero-Trust Tenant Security Policy
            </h3>
            <span className="text-[11px] font-mono text-slate-400">
              DEK v{props.session.activeTenant.dekKeyVersion} · {props.session.activeTenant.dataRegion}
            </span>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              CIDR IP Allowlist (comma-separated, empty = allow all)
            </label>
            <input
              type="text"
              value={ipText}
              onChange={(e) => setIpText(e.target.value)}
              placeholder="e.g. 10.0.0.0/8, 127.0.0.1/32"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={requireMfa}
                onChange={(e) => setRequireMfa(e.target.checked)}
              />
              Enforce TOTP MFA for Admins
            </label>
            <label className="flex items-center gap-2 text-xs text-rose-300">
              <input
                type="checkbox"
                checked={breakGlass}
                onChange={(e) => setBreakGlass(e.target.checked)}
              />
              Allow Break-Glass Override
            </label>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Default Deletion Holding Period (days)
            </label>
            <input
              type="number"
              min={0}
              max={365}
              value={holdingDays}
              onChange={(e) => setHoldingDays(Number(e.target.value))}
              className="w-32 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
            />
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2 text-xs font-semibold"
            >
              Save Policy
            </button>
            <button
              type="button"
              onClick={rotateDek}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Rotate Tenant Encryption DEK
            </button>
            <button
              type="button"
              onClick={startMfaSetup}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 px-3 py-2 text-xs font-semibold"
            >
              {props.session.user.mfaEnrolled ? "Re-enroll Personal TOTP MFA" : "Enroll Personal TOTP MFA"}
            </button>
          </div>

          {mfaSetup && (
            <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4 space-y-3">
              <div className="text-xs font-semibold text-white">Scan QR Code in Authenticator App</div>
              <div className="flex flex-wrap items-center gap-4">
                <img src={mfaSetup.qrDataUrl} alt="TOTP QR" className="w-28 h-28 rounded bg-white p-1" />
                <div className="space-y-2 flex-1 min-w-[200px]">
                  <div className="text-[11px] font-mono text-slate-400 break-all">
                    Secret: {mfaSetup.secret}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                      placeholder="6-digit TOTP code"
                      className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white w-36"
                    />
                    <button
                      type="button"
                      onClick={confirmMfaSetup}
                      className="rounded bg-emerald-500 text-slate-950 px-3 py-1 text-xs font-semibold"
                    >
                      Verify &amp; Enable
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {mfaBackupCodes && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
              <div className="font-semibold text-emerald-300 mb-1">
                One-Time Backup Recovery Codes (save offline):
              </div>
              <div className="grid grid-cols-4 gap-1 font-mono text-slate-200">
                {mfaBackupCodes.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
            </div>
          )}
        </form>

        <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-cyan-400" />
            Automation REST API &amp; CLI Keys
          </h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
            />
            <button
              onClick={createKey}
              className="rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 px-3 py-2 text-xs font-semibold"
            >
              Generate Key
            </button>
          </div>
          {revealedKey && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs font-mono text-emerald-200 break-all">
              <div className="font-sans font-semibold mb-1">
                Copy your CLI/API key now (not stored in plaintext):
              </div>
              {revealedKey}
            </div>
          )}
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {apiKeys.map((k) => (
              <div
                key={k.id}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-white">{k.name}</span>{" "}
                  <span className="font-mono text-slate-400">({k.keyPrefix}…)</span>
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill status={k.revokedAt ? "revoked" : k.role} />
                  {!k.revokedAt && (
                    <button
                      onClick={() => revokeKey(k.id)}
                      className="text-rose-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white">
              Periodic Manager Access Reviews ({campaigns.length})
            </h3>
            <p className="text-xs text-slate-400">
              Schedule manager attestations across active SaaS &amp; cloud entitlements.
            </p>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
            />
            <button
              type="button"
              onClick={createReviewCampaign}
              className="rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 px-3 py-1.5 text-xs font-semibold"
            >
              Start Review Campaign
            </button>
          </div>
        </div>
        {campaigns.map((c) => (
          <div key={c.id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-white">{c.name}</span>
              <StatusPill status={c.status} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {c.items.slice(0, 6).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="text-slate-300 truncate pr-2">
                    {item.employeeEmail} · <strong>{item.appName}</strong> ({item.role})
                  </span>
                  {item.decision === "pending" ? (
                    <div className="flex gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => decideReviewItem(c.id, item.id, "keep")}
                        className="rounded bg-emerald-500/20 text-emerald-300 px-2 py-0.5"
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        onClick={() => decideReviewItem(c.id, item.id, "revoke")}
                        className="rounded bg-rose-500/20 text-rose-300 px-2 py-0.5"
                      >
                        Revoke
                      </button>
                    </div>
                  ) : (
                    <StatusPill status={item.decision} />
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              Tamper-Evident Append-Only Audit Ledger ({props.auditLogs.length})
            </h3>
            <p className="text-xs text-slate-400">
              Every action is SHA-256 hash-chained per tenant and signed with HMAC-SHA256.
            </p>
          </div>
          <button
            onClick={verifyLedger}
            className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2 text-xs font-semibold"
          >
            Verify Cryptographic Chain Integrity
          </button>
        </div>

        {verifyResult && (
          <div
            className={`rounded-xl border p-3.5 text-xs ${
              verifyResult.valid
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            <strong>{verifyResult.valid ? "VERIFIED INTACT" : "INTEGRITY FAILURE"}:</strong>{" "}
            Checked {verifyResult.checkedCount} sequential record(s), latest sequence #
            {verifyResult.latestSequence}, head hash <code>{verifyResult.latestHash.slice(0, 24)}…</code>
            {verifyResult.reason ? ` (${verifyResult.reason})` : ""}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="p-2.5">Seq</th>
                <th className="p-2.5">Timestamp</th>
                <th className="p-2.5">Actor</th>
                <th className="p-2.5">Action</th>
                <th className="p-2.5">Object</th>
                <th className="p-2.5">SHA-256 Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
              {props.auditLogs.map((a) => (
                <tr key={a.id} className="hover:bg-slate-900/40">
                  <td className="p-2.5 text-emerald-400">#{a.sequenceNum}</td>
                  <td className="p-2.5 text-slate-400">{a.createdAtIso}</td>
                  <td className="p-2.5 text-slate-200 font-sans">{a.actorLabel}</td>
                  <td className="p-2.5 text-cyan-300">{a.action}</td>
                  <td className="p-2.5 text-slate-400">
                    {a.objectType}:{a.objectId.slice(0, 8)}
                  </td>
                  <td className="p-2.5 text-slate-500">{a.payloadHash.slice(0, 18)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
