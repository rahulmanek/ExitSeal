"use client";

import React, { useState } from "react";
import {
  KeyRound,
  Plus,
  Search,
  ShieldOff,
  Trash2,
  UserCheck,
  Users,
} from "lucide-react";
import { StatusPill } from "./OverviewAndRunsView";
import type { DiscoveredAssetRow, EmployeeRow } from "./types";

export function DirectoryView(props: {
  employees: EmployeeRow[];
  onInitiateForEmployee: (employeeId: string) => void;
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [dept, setDept] = useState("Engineering");
  const [tz, setTz] = useState("America/New_York");
  const [isPrivileged, setIsPrivileged] = useState(false);

  async function addEmployee(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await fetch("/api/v1/employees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, email, department: dept, timezone: tz, isPrivileged }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create employee");
      props.onNotify(`Added ${email} to directory`);
      setShowAdd(false);
      setFullName("");
      setEmail("");
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  async function gdprPurge(emp: EmployeeRow) {
    try {
      const res = await fetch(`/api/v1/employees/${emp.id}/gdpr-purge`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "GDPR purge blocked");
      props.onNotify(`GDPR data purged for ${emp.email}`);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "GDPR purge failed", true);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-400" />
            Corporate Workforce Directory ({props.employees.length})
          </h3>
          <p className="text-xs text-slate-400">
            Synced from HRIS/IdP or provisioned manually, including archived snapshots for Rehire
            restoration.
          </p>
        </div>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          Add Workforce Member
        </button>
      </div>

      {showAdd && (
        <form
          onSubmit={addEmployee}
          className="rounded-xl border border-slate-800 bg-[#0f1624] p-4 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
        >
          <input
            required
            placeholder="Full Name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <input
            required
            type="email"
            placeholder="email@company.io"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <input
            placeholder="Department"
            value={dept}
            onChange={(e) => setDept(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          />
          <select
            value={tz}
            onChange={(e) => setTz(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
          >
            <option value="America/New_York">America/New_York</option>
            <option value="America/Los_Angeles">America/Los_Angeles</option>
            <option value="Europe/Dublin">Europe/Dublin</option>
            <option value="Europe/Stockholm">Europe/Stockholm</option>
            <option value="UTC">UTC</option>
          </select>
          <div className="flex items-center gap-2">
            <label className="text-[11px] text-slate-300 flex items-center gap-1">
              <input
                type="checkbox"
                checked={isPrivileged}
                onChange={(e) => setIsPrivileged(e.target.checked)}
              />
              Privileged
            </label>
            <button
              type="submit"
              className="ml-auto rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950"
            >
              Save
            </button>
          </div>
        </form>
      )}

      <div className="rounded-xl border border-slate-800 bg-[#0f1624] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="p-3.5">Employee</th>
              <th className="p-3.5">Dept / Type</th>
              <th className="p-3.5">Timezone / HR</th>
              <th className="p-3.5">Risk &amp; Flags</th>
              <th className="p-3.5">Status</th>
              <th className="p-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {props.employees.map((emp) => (
              <tr key={emp.id} className="hover:bg-slate-900/40">
                <td className="p-3.5">
                  <div className="font-semibold text-white">{emp.fullName}</div>
                  <div className="text-slate-400">{emp.email}</div>
                </td>
                <td className="p-3.5 text-slate-300">
                  <div>{emp.department}</div>
                  <div className="text-[11px] text-slate-500">
                    {emp.title} · {emp.employmentType}
                  </div>
                </td>
                <td className="p-3.5 text-slate-300">
                  <div>{emp.timezone}</div>
                  <div className="text-[11px] text-slate-500">Source: {emp.hrSource}</div>
                </td>
                <td className="p-3.5 space-x-1">
                  <StatusPill status={emp.riskLevel} />
                  {emp.isPrivileged && (
                    <span className="rounded bg-rose-500/15 border border-rose-500/30 px-1.5 py-0.5 text-[10px] text-rose-300">
                      Privileged
                    </span>
                  )}
                  {emp.hasActiveLegalHold && (
                    <span className="rounded bg-amber-500/20 border border-amber-400/40 px-1.5 py-0.5 text-[10px] text-amber-200">
                      Legal Hold
                    </span>
                  )}
                  {(emp.snapshotCount ?? 0) > 0 && (
                    <span className="rounded bg-cyan-500/15 border border-cyan-500/30 px-1.5 py-0.5 text-[10px] text-cyan-300">
                      Snapshot Ready
                    </span>
                  )}
                </td>
                <td className="p-3.5">
                  <StatusPill status={emp.status} />
                </td>
                <td className="p-3.5 text-right space-x-2">
                  <button
                    onClick={() => props.onInitiateForEmployee(emp.id)}
                    className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 px-2.5 py-1 text-[11px] font-semibold text-emerald-300"
                  >
                    Lifecycle Flow
                  </button>
                  <button
                    onClick={() => gdprPurge(emp)}
                    title="GDPR Right-to-Erasure Purge (Blocked if Legal Hold is active)"
                    className="rounded-lg border border-slate-700 hover:border-rose-500/40 hover:text-rose-300 px-2 py-1 text-[11px] text-slate-400 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    GDPR Purge
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function DiscoveryView(props: {
  assets: DiscoveredAssetRow[];
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [scanning, setScanning] = useState(false);

  async function runScan() {
    setScanning(true);
    try {
      const res = await fetch("/api/v1/discovery/scan", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Discovery scan failed");
      props.onNotify(
        `Scanned ${data.employeesScanned} employees across ${data.connectorsQueried} configured connectors (${data.newFindings} new findings)`
      );
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Scan failed", true);
    } finally {
      setScanning(false);
    }
  }

  async function resolveAsset(
    id: string,
    action: "revoke_oauth" | "transfer_to_service_account" | "mark_rotated" | "dismiss"
  ) {
    try {
      const res = await fetch(`/api/v1/discovery/${id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          serviceAccountTarget:
            action === "transfer_to_service_account"
              ? "svc-it-platform@company.io"
              : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Action failed");
      props.onNotify(`Updated asset (${action})`);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-amber-400" />
            Shadow SaaS, OAuth Grants &amp; Shared Privilege Explorer
          </h3>
          <p className="text-xs text-slate-400">
            Agentless discovery across Google Reports, Entra OAuth grants, GitHub PATs, and
            first-user/shared accounts.
          </p>
        </div>
        <button
          onClick={runScan}
          disabled={scanning}
          className="rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
        >
          <Search className="w-4 h-4" />
          {scanning ? "Scanning Connectors..." : "Run Agentless Discovery Scan"}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {props.assets.map((asset) => (
          <div
            key={asset.id}
            className="rounded-xl border border-slate-800 bg-[#0f1624] p-4 space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white">{asset.appName}</div>
                <div className="text-xs text-slate-400">
                  {asset.employee?.email ?? "Organization asset"} · Source: {asset.sourceProvider} ·
                  Type: {asset.assetType.replace(/_/g, " ")}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <StatusPill status={asset.riskSeverity} />
                <StatusPill status={asset.status} />
              </div>
            </div>

            {asset.scopesOrPermissions.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {asset.scopesOrPermissions.map((s) => (
                  <span
                    key={s}
                    className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300"
                  >
                    {s}
                  </span>
                ))}
              </div>
            )}

            {(asset.status === "active" || asset.status === "rotation_required") && (
              <div className="flex flex-wrap gap-2 pt-1">
                {(asset.assetType === "oauth_grant" ||
                  asset.assetType === "user_api_key" ||
                  asset.assetType === "ai_tool") && (
                  <button
                    onClick={() => resolveAsset(asset.id, "revoke_oauth")}
                    className="rounded-lg bg-rose-500/15 border border-rose-500/30 hover:bg-rose-500/25 px-2.5 py-1 text-xs font-semibold text-rose-300 flex items-center gap-1"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    Revoke Token
                  </button>
                )}
                {asset.assetType === "first_user_owner" && (
                  <button
                    onClick={() => resolveAsset(asset.id, "transfer_to_service_account")}
                    className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 px-2.5 py-1 text-xs font-semibold text-emerald-300 flex items-center gap-1"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Shift to Service Account
                  </button>
                )}
                {asset.assetType === "shared_role_account" && (
                  <button
                    onClick={() => resolveAsset(asset.id, "mark_rotated")}
                    className="rounded-lg bg-amber-500/15 border border-amber-500/30 hover:bg-amber-500/25 px-2.5 py-1 text-xs font-semibold text-amber-300"
                  >
                    Confirm Secret Rotated
                  </button>
                )}
                <button
                  onClick={() => resolveAsset(asset.id, "dismiss")}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-400 hover:bg-slate-800"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
