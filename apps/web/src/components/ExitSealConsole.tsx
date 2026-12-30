"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  AlertTriangle,
  Building2,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  LogOut,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";
import { OverviewView } from "./OverviewAndRunsView";
import type {
  ApprovalRow,
  AuditLogRow,
  DeviceRow,
  DiscoveredAssetRow,
  EmployeeRow,
  IntegrationRow,
  LegalHoldRow,
  RunRow,
  SessionInfo,
} from "./types";

const RunsView = dynamic(() =>
  import("./OverviewAndRunsView").then((m) => m.RunsView)
);
const ExceptionsAndApprovalsView = dynamic(() =>
  import("./ExceptionsAndApprovalsView").then(
    (m) => m.ExceptionsAndApprovalsView
  )
);
const DirectoryView = dynamic(() =>
  import("./DirectoryAndDiscoveryView").then((m) => m.DirectoryView)
);
const DiscoveryView = dynamic(() =>
  import("./DirectoryAndDiscoveryView").then((m) => m.DiscoveryView)
);
const ConnectorsView = dynamic(() =>
  import("./ConnectorsView").then((m) => m.ConnectorsView)
);
const DevicesAndLegalHoldView = dynamic(() =>
  import("./DevicesLegalAuditView").then((m) => m.DevicesAndLegalHoldView)
);
const AuditAndSecurityView = dynamic(() =>
  import("./DevicesLegalAuditView").then((m) => m.AuditAndSecurityView)
);
const InitiateModal = dynamic(() =>
  import("./InitiateModal").then((m) => m.InitiateModal)
);

type TabId =
  | "overview"
  | "runs"
  | "exceptions"
  | "directory"
  | "connectors"
  | "discovery"
  | "devices"
  | "audit";

export function ExitSealConsole({ initialSession }: { initialSession: SessionInfo }) {
  const [session, setSession] = useState<SessionInfo>(initialSession);
  const [tab, setTab] = useState<TabId>("overview");
  const [metrics, setMetrics] = useState({
    totalEmployees: 0,
    activeRuns: 0,
    exceptionQueueCount: 0,
    pendingApprovalsCount: 0,
    activeShadowAndOAuthCount: 0,
    devicesPendingReturn: 0,
    activeLegalHolds: 0,
    configuredConnectors: 0,
    totalCatalogConnectors: 20,
    cleanCompletionRate: 100,
    missedAccessRate: 0,
  });
  const [recentRuns, setRecentRuns] = useState<RunRow[]>([]);
  const [recentAudits, setRecentAudits] = useState<AuditLogRow[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRow[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([]);
  const [assets, setAssets] = useState<DiscoveredAssetRow[]>([]);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [legalHolds, setLegalHolds] = useState<LegalHoldRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [initiateEmpId, setInitiateEmpId] = useState<string | undefined>(undefined);
  const [showInitiate, setShowInitiate] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadedSlices = useRef<Set<string>>(new Set());

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => setToast(null), 5000);
  }, []);

  const loadDashboard = useCallback(async () => {
    const dashRes = await fetch("/api/v1/dashboard");
    if (dashRes.status === 403) {
      const errBody = await dashRes.json().catch(() => ({}));
      if (errBody.code === "MFA_ENROLLMENT_REQUIRED") {
        setTab("audit");
        notify(
          "Target workspace enforces Admin TOTP MFA — enroll TOTP MFA below to continue.",
          true
        );
        return false;
      }
    }
    if (dashRes.ok) {
      const d = await dashRes.json();
      setMetrics(d.metrics);
      setRecentRuns(d.recentRuns ?? []);
      setRecentAudits(d.recentAudits ?? []);
    }
    return true;
  }, [notify]);

  const ensureSlice = useCallback(
    async (
      key:
        | "runs"
        | "employees"
        | "approvals"
        | "integrations"
        | "discovery"
        | "devices"
        | "legal-holds"
        | "audit",
      force = false
    ) => {
      if (!force && loadedSlices.current.has(key)) return;
      if (key === "runs") {
        const res = await fetch("/api/v1/runs?limit=50");
        if (res.ok) {
          setRuns((await res.json()).runs ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "employees") {
        const res = await fetch("/api/v1/employees");
        if (res.ok) {
          setEmployees((await res.json()).employees ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "approvals") {
        const res = await fetch("/api/v1/approvals");
        if (res.ok) {
          setApprovals((await res.json()).approvals ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "integrations") {
        const res = await fetch("/api/v1/integrations");
        if (res.ok) {
          setIntegrations((await res.json()).integrations ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "discovery") {
        const res = await fetch("/api/v1/discovery");
        if (res.ok) {
          setAssets((await res.json()).assets ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "devices") {
        const res = await fetch("/api/v1/devices");
        if (res.ok) {
          setDevices((await res.json()).devices ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "legal-holds") {
        const res = await fetch("/api/v1/legal-holds");
        if (res.ok) {
          setLegalHolds((await res.json()).legalHolds ?? []);
          loadedSlices.current.add(key);
        }
      } else if (key === "audit") {
        const res = await fetch("/api/v1/audit?limit=100");
        if (res.ok) {
          setAuditLogs((await res.json()).auditLogs ?? []);
          loadedSlices.current.add(key);
        }
      }
    },
    []
  );

  const loadTabSlices = useCallback(
    async (targetTab: TabId, force = false) => {
      setRefreshing(true);
      try {
        if (force || targetTab === "overview") {
          const ok = await loadDashboard();
          if (!ok) return;
        }
        if (targetTab === "runs") {
          await ensureSlice("runs", force);
        } else if (targetTab === "exceptions") {
          await Promise.all([
            ensureSlice("runs", force),
            ensureSlice("approvals", force),
          ]);
        } else if (targetTab === "directory") {
          await ensureSlice("employees", force);
        } else if (targetTab === "connectors") {
          await ensureSlice("integrations", force);
        } else if (targetTab === "discovery") {
          await ensureSlice("discovery", force);
        } else if (targetTab === "devices") {
          await Promise.all([
            ensureSlice("devices", force),
            ensureSlice("legal-holds", force),
            ensureSlice("employees", false),
          ]);
        } else if (targetTab === "audit") {
          await ensureSlice("audit", force);
        }
      } finally {
        setRefreshing(false);
      }
    },
    [ensureSlice, loadDashboard]
  );

  const refreshActive = useCallback(async () => {
    loadedSlices.current.clear();
    await loadTabSlices(tab, true);
  }, [loadTabSlices, tab]);

  useEffect(() => {
    void loadTabSlices(tab, false);
  }, [tab, loadTabSlices]);

  async function openInitiateModal(empId?: string) {
    setInitiateEmpId(empId);
    setShowInitiate(true);
    if (!loadedSlices.current.has("employees")) {
      await ensureSlice("employees", false);
    }
  }

  async function switchTenant(targetTenantId: string) {
    setRefreshing(true);
    try {
      const res = await fetch("/api/auth/switch-tenant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetTenantId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to switch workspace");
      const meRes = await fetch("/api/auth/me");
      if (meRes.ok) setSession(await meRes.json());
      loadedSlices.current.clear();
      notify(`Switched workspace to ${data.activeTenantName}`);
      await loadTabSlices(tab, true);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Switch failed", true);
    } finally {
      setRefreshing(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const navItems: Array<{
    id: TabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    {
      id: "runs",
      label: "Workflow Runs & DAG",
      icon: Activity,
      badge: metrics.activeRuns || undefined,
    },
    {
      id: "exceptions",
      label: "Exceptions & Approvals",
      icon: AlertTriangle,
      badge: metrics.exceptionQueueCount + metrics.pendingApprovalsCount || undefined,
    },
    { id: "directory", label: "Directory & Snapshots", icon: Users },
    { id: "connectors", label: "Integration Hub", icon: PlugZap },
    {
      id: "discovery",
      label: "Discovery & OAuth",
      icon: KeyRound,
      badge: metrics.activeShadowAndOAuthCount || undefined,
    },
    { id: "devices", label: "Devices & Legal Hold", icon: HardDrive },
    { id: "audit", label: "Audit Ledger & Security", icon: ShieldCheck },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#090d16]">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#090d16]/90 backdrop-blur px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <span className="font-bold text-white tracking-tight">ExitSeal</span>
              <span className="ml-2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                {session.activeTenant.dataRegion}
              </span>
            </div>
          </div>

          {session.accessibleTenants.length > 1 ? (
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-xs">
              <Building2 className="w-3.5 h-3.5 text-cyan-400" />
              <select
                value={session.activeTenant.id}
                onChange={(e) => switchTenant(e.target.value)}
                className="bg-transparent text-slate-200 focus:outline-none"
              >
                {session.accessibleTenants.map((t) => (
                  <option key={t.id} value={t.id} className="bg-slate-900">
                    {t.name} ({t.dataRegion})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="text-xs text-slate-400 font-medium">
              {session.activeTenant.name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => openInitiateModal(employees[0]?.id)}
            className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <Zap className="w-3.5 h-3.5" />
            Initiate Lifecycle Flow
          </button>

          <button
            onClick={refreshActive}
            className="rounded-lg border border-slate-800 hover:bg-slate-800 p-1.5 text-slate-400 hover:text-white"
            title="Refresh state"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-300 border-l border-slate-800 pl-3">
            <span>{session.user.email}</span>
            <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
              {session.user.role}
            </span>
          </div>

          <button
            onClick={logout}
            className="rounded-lg border border-slate-800 hover:bg-slate-800 p-1.5 text-slate-400 hover:text-rose-300"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <div className="flex flex-1">
        <aside className="w-60 shrink-0 border-r border-slate-800 bg-[#0b101b] p-3 space-y-1 hidden md:block">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium transition ${
                  active
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200 border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        <main className="flex-1 p-6 overflow-y-auto">
          <div className="flex md:hidden gap-2 overflow-x-auto pb-4 mb-4 border-b border-slate-800">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium ${
                  tab === item.id
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "bg-slate-900 text-slate-400"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {tab === "overview" && (
            <OverviewView
              metrics={metrics}
              recentRuns={recentRuns}
              recentAudits={recentAudits}
              onSelectRun={(id) => {
                setSelectedRunId(id);
                setTab("runs");
              }}
              onNavigate={(next) => setTab(next as TabId)}
            />
          )}

          {tab === "runs" && (
            <RunsView
              runs={runs}
              selectedRunId={selectedRunId}
              onSelectRun={setSelectedRunId}
              onNotify={notify}
            />
          )}

          {tab === "exceptions" && (
            <ExceptionsAndApprovalsView
              runs={runs}
              approvals={approvals}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}

          {tab === "directory" && (
            <DirectoryView
              employees={employees}
              onInitiateForEmployee={(empId) => {
                void openInitiateModal(empId);
              }}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}

          {tab === "connectors" && (
            <ConnectorsView
              integrations={integrations}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}

          {tab === "discovery" && (
            <DiscoveryView
              assets={assets}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}

          {tab === "devices" && (
            <DevicesAndLegalHoldView
              devices={devices}
              legalHolds={legalHolds}
              employees={employees}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}

          {tab === "audit" && (
            <AuditAndSecurityView
              session={session}
              auditLogs={auditLogs}
              onRefresh={refreshActive}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {showInitiate && (
        <InitiateModal
          employees={employees}
          breakGlassEnabled={session.activeTenant.breakGlassEnabled}
          initialEmployeeId={initiateEmpId}
          onClose={() => setShowInitiate(false)}
          onInitiated={refreshActive}
          onNotify={notify}
        />
      )}

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-3 text-xs font-medium shadow-2xl ${
            toast.isError
              ? "border-rose-500/40 bg-rose-950/95 text-rose-200"
              : "border-emerald-500/40 bg-emerald-950/95 text-emerald-200"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
