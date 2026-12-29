"use client";

import React, { useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  HardDrive,
  KeyRound,
  Lock,
  PlugZap,
  Scale,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { AuditLogRow, RunRow } from "./types";

const STATUS_STYLE: Record<string, string> = {
  completed: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  completed_with_manual: "bg-teal-500/15 text-teal-300 border-teal-500/30",
  running: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  scheduled: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  awaiting_approval: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  awaiting_dual_control: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  exception_queue: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  legal_hold: "bg-amber-500/20 text-amber-200 border-amber-400/40",
  holding_period: "bg-slate-700/60 text-slate-300 border-slate-600",
  succeeded: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  manual_required: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  blocked_legal_hold: "bg-rose-500/20 text-rose-200 border-rose-500/40",
  failed: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  pending: "bg-slate-800 text-slate-400 border-slate-700",
  queued: "bg-cyan-500/10 text-cyan-400 border-cyan-500/20",
  skipped: "bg-slate-800 text-slate-500 border-slate-700",
};

export function StatusPill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status] ?? "bg-slate-800 text-slate-300 border-slate-700"}`}
    >
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function OverviewView(props: {
  metrics: {
    totalEmployees: number;
    activeRuns: number;
    exceptionQueueCount: number;
    pendingApprovalsCount: number;
    activeShadowAndOAuthCount: number;
    devicesPendingReturn: number;
    activeLegalHolds: number;
    configuredConnectors: number;
    totalCatalogConnectors: number;
    cleanCompletionRate: number;
    missedAccessRate: number;
  };
  recentRuns: RunRow[];
  recentAudits: AuditLogRow[];
  onSelectRun: (runId: string) => void;
  onNavigate: (tab: string) => void;
}) {
  const kpis = [
    {
      label: "Active Offboards",
      value: props.metrics.activeRuns,
      icon: Activity,
      tone: "text-cyan-400",
      onClick: () => props.onNavigate("runs"),
    },
    {
      label: "Exception Queue",
      value: props.metrics.exceptionQueueCount,
      icon: AlertTriangle,
      tone: props.metrics.exceptionQueueCount > 0 ? "text-rose-400" : "text-emerald-400",
      onClick: () => props.onNavigate("exceptions"),
    },
    {
      label: "Approvals & Dual Control",
      value: props.metrics.pendingApprovalsCount,
      icon: ShieldCheck,
      tone: props.metrics.pendingApprovalsCount > 0 ? "text-amber-400" : "text-emerald-400",
      onClick: () => props.onNavigate("exceptions"),
    },
    {
      label: "Shadow SaaS & OAuth Risks",
      value: props.metrics.activeShadowAndOAuthCount,
      icon: KeyRound,
      tone: "text-amber-400",
      onClick: () => props.onNavigate("discovery"),
    },
    {
      label: "Devices Awaiting Return",
      value: props.metrics.devicesPendingReturn,
      icon: HardDrive,
      tone: "text-indigo-400",
      onClick: () => props.onNavigate("devices"),
    },
    {
      label: "Active Legal Holds",
      value: props.metrics.activeLegalHolds,
      icon: Scale,
      tone: "text-amber-300",
      onClick: () => props.onNavigate("devices"),
    },
    {
      label: "Configured Connectors",
      value: `${props.metrics.configuredConnectors}/${props.metrics.totalCatalogConnectors}`,
      icon: PlugZap,
      tone: "text-emerald-400",
      onClick: () => props.onNavigate("connectors"),
    },
    {
      label: "Clean Residual Rate",
      value: `${100 - props.metrics.missedAccessRate}%`,
      icon: Lock,
      tone: "text-emerald-400",
      onClick: () => props.onNavigate("runs"),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.label}
              onClick={k.onClick}
              className="text-left rounded-xl border border-slate-800 bg-[#0f1624] hover:border-slate-700 p-4 transition"
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-slate-400">{k.label}</span>
                <Icon className={`w-4 h-4 ${k.tone}`} />
              </div>
              <div className="text-2xl font-bold text-white">{k.value}</div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-white">Recent Lifecycle Runs</h3>
            <button
              onClick={() => props.onNavigate("runs")}
              className="text-xs text-emerald-400 hover:underline"
            >
              View all runs →
            </button>
          </div>
          {props.recentRuns.length === 0 ? (
            <div className="text-xs text-slate-500 py-8 text-center">
              No offboarding workflows executed yet in this tenant. Click &ldquo;Initiate Lifecycle
              Flow&rdquo; above to launch a run.
            </div>
          ) : (
            <div className="space-y-2.5">
              {props.recentRuns.map((run) => (
                <button
                  key={run.id}
                  onClick={() => props.onSelectRun(run.id)}
                  className="w-full text-left rounded-lg border border-slate-800/80 bg-slate-900/50 hover:bg-slate-900 p-3 flex items-center justify-between transition"
                >
                  <div>
                    <div className="text-sm font-medium text-white">
                      {run.employee?.fullName ?? run.employeeId}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {run.workflowType.replace(/_/g, " ")} · Risk {run.riskScore}/100 · TZ{" "}
                      {run.targetTimezone}
                    </div>
                  </div>
                  <StatusPill status={run.status} />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-white">
              Tamper-Evident Audit Stream
            </h3>
            <button
              onClick={() => props.onNavigate("audit")}
              className="text-xs text-emerald-400 hover:underline"
            >
              Verify ledger →
            </button>
          </div>
          <div className="space-y-2">
            {props.recentAudits.map((a) => (
              <div
                key={a.id}
                className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-3 py-2 flex items-center justify-between text-xs"
              >
                <div className="min-w-0 pr-3">
                  <div className="font-mono text-[11px] text-emerald-400 truncate">
                    #{a.sequenceNum} · {a.action}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {a.actorLabel} → {a.objectType}:{a.objectId.slice(0, 8)}
                  </div>
                </div>
                <div className="text-[10px] font-mono text-slate-500 shrink-0">
                  {a.payloadHash.slice(0, 10)}…
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function RunsView(props: {
  runs: RunRow[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const selected = props.runs.find((r) => r.id === props.selectedRunId) ?? props.runs[0] ?? null;

  async function downloadCertificate(runId: string) {
    setDownloading(true);
    try {
      const res = await fetch(`/api/v1/runs/${runId}/certificate`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to generate certificate");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `exitseal-certificate-${runId.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      props.onNotify("Exported signed SOC2 compliance certificate");
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Export failed", true);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0f1624] p-4 space-y-2.5 max-h-[75vh] overflow-y-auto">
        <h3 className="text-sm font-semibold text-white mb-2">
          Workflow Executions ({props.runs.length})
        </h3>
        {props.runs.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">No workflow runs yet.</p>
        ) : (
          props.runs.map((r) => (
            <button
              key={r.id}
              onClick={() => props.onSelectRun(r.id)}
              className={`w-full text-left rounded-lg border p-3 transition ${
                selected?.id === r.id
                  ? "border-emerald-500/50 bg-emerald-500/10"
                  : "border-slate-800 bg-slate-900/40 hover:bg-slate-900"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white">
                  {r.employee?.fullName ?? r.employeeId.slice(0, 8)}
                </span>
                <StatusPill status={r.status} />
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {r.workflowType.replace(/_/g, " ")} · Trigger: {r.triggerSource}
              </div>
              <div className="mt-1.5 flex items-center gap-3 text-[11px] text-slate-400">
                <span>Risk: {r.riskScore}/100</span>
                <span>Steps: {r.tasks.length}</span>
                {r.breakGlassUsed && (
                  <span className="text-rose-400 font-semibold">BREAK-GLASS</span>
                )}
              </div>
            </button>
          ))
        )}
      </div>

      <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0f1624] p-5 space-y-5 max-h-[75vh] overflow-y-auto">
        {!selected ? (
          <div className="text-xs text-slate-500 py-12 text-center">
            Select a workflow run to inspect its DAG step execution and residual scans.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold text-white">
                    {selected.employee?.fullName ?? selected.employeeId}
                  </h3>
                  <StatusPill status={selected.status} />
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  {selected.employee?.email} · {selected.workflowType.replace(/_/g, " ")} ·
                  Initiated by {selected.initiatedByActor}
                </div>
                {selected.riskFactors.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selected.riskFactors.map((f) => (
                      <span
                        key={f}
                        className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <button
                onClick={() => downloadCertificate(selected.id)}
                disabled={downloading}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-3 py-1.5 text-xs font-semibold text-emerald-300 flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                {downloading ? "Exporting..." : "Compliance Certificate"}
              </button>
            </div>

            {selected.residualChecks.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <FileCheck2 className="w-4 h-4 text-emerald-400" />
                    Post-Exit Residual Access Scan
                  </span>
                  <StatusPill status={selected.residualChecks[0]!.overallStatus} />
                </div>
                {selected.residualChecks[0]!.findings.length === 0 ? (
                  <p className="text-xs text-emerald-300">
                    Zero lingering active accounts or OAuth grants detected across enabled connectors.
                  </p>
                ) : (
                  <div className="space-y-1.5 mt-2">
                    {selected.residualChecks[0]!.findings.map((f, idx) => (
                      <div
                        key={idx}
                        className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-200"
                      >
                        <strong>[{f.provider}]</strong> {f.detail} — {f.remediationHint}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Execution DAG Steps ({selected.tasks.length})
              </div>
              {selected.tasks.map((t) => (
                <div
                  key={t.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium text-white">
                      {t.status === "succeeded" ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : t.status === "failed" || t.status === "blocked_legal_hold" ? (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      ) : t.status === "manual_required" || t.status === "awaiting_approval" ? (
                        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <Clock className="w-4 h-4 text-cyan-400 shrink-0" />
                      )}
                      <span>{t.name}</span>
                    </div>
                    <StatusPill status={t.status} />
                  </div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap gap-3">
                    <span>Phase: {t.phase}</span>
                    {t.connectorProvider && <span>Connector: {t.connectorProvider}</span>}
                    <span>Attempts: {t.attemptCount}/{t.maxAttempts}</span>
                    {t.requiresDualControl && (
                      <span className="text-orange-300 font-semibold">Dual Control</span>
                    )}
                  </div>
                  {t.resultPayload && typeof t.resultPayload.summary === "string" && (
                    <div className="text-[11px] text-emerald-300/90">
                      {t.resultPayload.summary}
                    </div>
                  )}
                  {t.manualInstructions && (
                    <pre className="whitespace-pre-wrap rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200 font-mono">
                      {t.manualInstructions}
                    </pre>
                  )}
                  {t.errorMessage && (
                    <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-300">
                      {t.errorMessage}
                    </div>
                  )}
                  {t.remediationNote && (
                    <div className="text-[11px] text-teal-300">
                      Remediation logged: {t.remediationNote}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
