"use client";

import React, { useState } from "react";
import { AlertTriangle, Check, RefreshCw, ShieldCheck, X } from "lucide-react";
import { StatusPill } from "./OverviewAndRunsView";
import type { ApprovalRow, RunRow, TaskRow } from "./types";

export function ExceptionsAndApprovalsView(props: {
  runs: RunRow[];
  approvals: ApprovalRow[];
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const exceptionTasks: Array<{ run: RunRow; task: TaskRow }> = [];
  for (const run of props.runs) {
    for (const task of run.tasks) {
      if (
        task.status === "manual_required" ||
        task.status === "failed" ||
        task.status === "blocked_legal_hold"
      ) {
        exceptionTasks.push({ run, task });
      }
    }
  }

  async function remediate(
    taskId: string,
    resolution: "mark_resolved" | "retry_automated" | "skip"
  ) {
    setBusyId(taskId);
    try {
      const note = notes[taskId]?.trim() || `Admin executed ${resolution}`;
      const res = await fetch(`/api/v1/tasks/${taskId}/remediate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolution, remediationNote: note }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Remediation failed");
      props.onNotify(`Task updated (${resolution})`);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    } finally {
      setBusyId(null);
    }
  }

  async function decideApproval(approvalId: string, decision: "approved" | "rejected") {
    setBusyId(approvalId);
    try {
      const res = await fetch(`/api/v1/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          comment: notes[approvalId]?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Approval failed");
      props.onNotify(`Approval recorded (${data.approval?.status ?? decision})`);
      props.onRefresh();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Failed", true);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5">
        <h3 className="text-base font-bold text-white flex items-center gap-2 mb-4">
          <ShieldCheck className="w-5 h-5 text-amber-400" />
          Approval Gates &amp; Dual-Control Queue ({props.approvals.filter((a) => a.status === "pending" || a.status === "partially_approved").length} pending)
        </h3>
        {props.approvals.length === 0 ? (
          <p className="text-xs text-slate-500">No approval requests in this tenant.</p>
        ) : (
          <div className="space-y-3">
            {props.approvals.map((a) => {
              const isPending = a.status === "pending" || a.status === "partially_approved";
              return (
                <div
                  key={a.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white">{a.title}</div>
                      <div className="text-xs text-slate-400">{a.description}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                        Signatures: {a.approvals.filter((d) => d.decision === "approved").length}/
                        {a.requiredApprovals}
                      </span>
                      <StatusPill status={a.status} />
                    </div>
                  </div>

                  {a.approvals.length > 0 && (
                    <div className="flex flex-wrap gap-2 text-[11px] text-slate-300">
                      {a.approvals.map((sig, i) => (
                        <span
                          key={i}
                          className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5"
                        >
                          {sig.approverEmail} ({sig.role}) · {sig.decision} via {sig.channel}
                        </span>
                      ))}
                    </div>
                  )}

                  {isPending && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        placeholder="Approval / verification comment..."
                        value={notes[a.id] ?? ""}
                        onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })}
                        className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                      />
                      <button
                        disabled={busyId === a.id}
                        onClick={() => decideApproval(a.id, "approved")}
                        className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Approve
                      </button>
                      <button
                        disabled={busyId === a.id}
                        onClick={() => decideApproval(a.id, "rejected")}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                      >
                        <X className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0f1624] p-5">
        <h3 className="text-base font-bold text-white flex items-center gap-2 mb-4">
          <AlertTriangle className="w-5 h-5 text-rose-400" />
          Exception &amp; Manual Fallback Queue ({exceptionTasks.length})
        </h3>
        {exceptionTasks.length === 0 ? (
          <p className="text-xs text-slate-500">
            Zero failed or manual-remediation tasks waiting.
          </p>
        ) : (
          <div className="space-y-3">
            {exceptionTasks.map(({ run, task }) => (
              <div
                key={task.id}
                className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {run.employee?.fullName ?? run.employeeId} — {task.name}
                    </div>
                    <div className="text-xs text-slate-400">
                      Connector: {task.connectorProvider ?? "internal"} · Step: {task.stepKey}
                    </div>
                  </div>
                  <StatusPill status={task.status} />
                </div>

                {task.manualInstructions && (
                  <pre className="whitespace-pre-wrap rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 font-mono">
                    {task.manualInstructions}
                  </pre>
                )}
                {task.errorMessage && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                    {task.errorMessage}
                  </div>
                )}

                {task.status !== "blocked_legal_hold" && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      placeholder="Document manual remediation evidence / ticket ID..."
                      value={notes[task.id] ?? ""}
                      onChange={(e) => setNotes({ ...notes, [task.id]: e.target.value })}
                      className="flex-1 min-w-[220px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                    />
                    <button
                      disabled={busyId === task.id}
                      onClick={() => remediate(task.id, "mark_resolved")}
                      className="rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 text-xs font-semibold"
                    >
                      Mark Resolved
                    </button>
                    <button
                      disabled={busyId === task.id}
                      onClick={() => remediate(task.id, "retry_automated")}
                      className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Step
                    </button>
                    <button
                      disabled={busyId === task.id}
                      onClick={() => remediate(task.id, "skip")}
                      className="rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 px-3 py-1.5 text-xs"
                    >
                      Skip
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
