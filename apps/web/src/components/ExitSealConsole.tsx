"use client";

import React, { useCallback, useEffect, useState } from "react";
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
import { OverviewView, RunsView } from "./OverviewAndRunsView";
import { ExceptionsAndApprovalsView } from "./ExceptionsAndApprovalsView";
import { DirectoryView, DiscoveryView } from "./DirectoryAndDiscoveryView";
import { ConnectorsView } from "./ConnectorsView";
import { DevicesAndLegalHoldView, AuditAndSecurityView } from "./DevicesLegalAuditView";
import { InitiateModal } from "./InitiateModal";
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

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => setToast(null), 5000);
  }, []);

  const loadAllData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [meRes, dashRes, empRes, runRes, appRes, intRes, discRes, devRes, holdRes, audRes] =
        await Promise.all([
          fetch("/api/auth/me"),
          fetch("/api/v1/dashboard"),
          fetch("/api/v1/employees"),
          fetch("/api/v1/runs"),
          fetch("/api/v1/approvals"),
          fetch("/api/v1/integrations"),
          fetch("/api/v1/discovery"),
          fetch("/api/v1/devices"),
          fetch("/api/v1/legal-holds"),
          fetch("/api/v1/audit?limit=100"),
        ]);

      if (meRes.ok) setSession(await meRes.json());
      if (dashRes.status === 403) {
        const errBody = await dashRes.json().catch(() => ({}));
        if (errBody.code === "MFA_ENROLLMENT_REQUIRED") {
          setTab("audit");
          notify("Target workspace enforces Admin TOTP MFA — enroll TOTP MFA below to continue.", true);
          return;
        }
      }
      if (dashRes.ok) {
        const d = await dashRes.json();
        setMetrics(d.metrics);
      }
      if (empRes.ok) setEmployees((await empRes.json()).employees ?? []);
      if (runRes.ok) setRuns((await runRes.json()).runs ?? []);
      if (appRes.ok) setApprovals((await appRes.json()).approvals ?? []);
      if (intRes.ok) setIntegrations((await intRes.json()).integrations ?? []);
      if (discRes.ok) setAssets((await discRes.json()).assets ?? []);
      if (devRes.ok) setDevices((await devRes.json()).devices ?? []);
      if (holdRes.ok) setLegalHolds((await holdRes.json()).legalHolds ?? []);
      if (audRes.ok) setAuditLogs((await audRes.json()).auditLogs ?? []);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  async function switchTenant(targetTenantId: string) {
    try {
      const res = await fetch("/api/auth/switch-tenant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetTenantId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to switch workspace");
      notify(`Switched workspace to ${data.activeTenantName}`);
      await loadAllData();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Switch failed", true);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const navItems: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "runs", label: "Workflow Runs & DAG", icon: Activity, badge: metrics.activeRuns || undefined },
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
            onClick={() => {
              setInitiateEmpId(employees[0]?.id);
              setShowInitiate(true);
            }}
            className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <Zap className="w-3.5 h-3.5" />
            Initiate Lifecycle Flow
          </button>

          <button
            onClick={loadAllData}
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
              recentRuns={runs.slice(0, 6)}
              recentAudits={auditLogs.slice(0, 8)}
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
              onRefresh={loadAllData}
              onNotify={notify}
            />
          )}

          {tab === "directory" && (
            <DirectoryView
              employees={employees}
              onInitiateForEmployee={(empId) => {
                setInitiateEmpId(empId);
                setShowInitiate(true);
              }}
              onRefresh={loadAllData}
              onNotify={notify}
            />
          )}

          {tab === "connectors" && (
            <ConnectorsView
              integrations={integrations}
              onRefresh={loadAllData}
              onNotify={notify}
            />
          )}

          {tab === "discovery" && (
            <DiscoveryView
              assets={assets}
              onRefresh={loadAllData}
              onNotify={notify}
            />
          )}

          {tab === "devices" && (
            <DevicesAndLegalHoldView
              devices={devices}
              legalHolds={legalHolds}
              employees={employees}
              onRefresh={loadAllData}
              onNotify={notify}
            />
          )}

          {tab === "audit" && (
            <AuditAndSecurityView
              session={session}
              auditLogs={auditLogs}
              onRefresh={loadAllData}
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
          onInitiated={loadAllData}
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
