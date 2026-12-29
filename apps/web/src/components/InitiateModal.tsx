"use client";

import React, { useState } from "react";
import { X, Zap, ShieldAlert } from "lucide-react";
import type { EmployeeRow, WorkflowType } from "./types";

export function InitiateModal(props: {
  employees: EmployeeRow[];
  breakGlassEnabled: boolean;
  initialEmployeeId?: string;
  onClose: () => void;
  onInitiated: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [employeeId, setEmployeeId] = useState(
    props.initialEmployeeId ?? props.employees[0]?.id ?? ""
  );
  const [workflowType, setWorkflowType] = useState<WorkflowType>("planned_resignation");
  const [delegateEmail, setDelegateEmail] = useState("alex.mercer@acmecloud.io");
  const [scheduledDate, setScheduledDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [cutoffLocalTime, setCutoffLocalTime] = useState("09:00");
  const [holdingDays, setHoldingDays] = useState(30);
  const [autoWipe, setAutoWipe] = useState(false);
  const [breakGlassUsed, setBreakGlassUsed] = useState(false);
  const [breakGlassReason, setBreakGlassReason] = useState("");
  const [moverNewDept, setMoverNewDept] = useState("Platform Security");
  const [moverRemoveGroups, setMoverRemoveGroups] = useState("eng-legacy, #sales-deals");
  const [moverAddGroups, setMoverAddGroups] = useState("sec-core, #sec-alerts");
  const [resumeDate, setResumeDate] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const selectedEmp = props.employees.find((e) => e.id === employeeId);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        employeeId,
        workflowType,
        delegateEmail: delegateEmail.trim() || undefined,
        holdingPeriodDays: holdingDays,
        autoWipeDevices: autoWipe,
        breakGlassUsed,
        breakGlassJustification: breakGlassUsed ? breakGlassReason : undefined,
      };
      if (
        workflowType === "planned_resignation" ||
        workflowType === "contractor_expiration"
      ) {
        payload.scheduledDateIso = scheduledDate;
        payload.cutoffLocalTime = cutoffLocalTime;
      }
      if (workflowType === "leave_of_absence" && resumeDate) {
        payload.resumeAtIso = new Date(resumeDate).toISOString();
      }
      if (workflowType === "internal_transfer") {
        payload.moverPayload = {
          previousDepartment: selectedEmp?.department,
          newDepartment: moverNewDept,
          removeGroups: moverRemoveGroups
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          addGroups: moverAddGroups
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        };
      }

      const res = await fetch("/api/v1/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to initiate workflow");
      props.onNotify(
        `Workflow ${workflowType} initiated (Risk Score: ${data.risk?.score ?? 0}/100)`
      );
      props.onInitiated();
      props.onClose();
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : "Initiation failed", true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-700 bg-[#0f1624] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-5">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Zap className="w-5 h-5 text-emerald-400" />
              Initiate Lifecycle Workflow
            </h2>
            <p className="text-xs text-slate-400">
              All steps are idempotent, tenant-isolated, and recorded in the signed audit ledger.
            </p>
          </div>
          <button
            onClick={props.onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Target Employee / Contractor
              </label>
              <select
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              >
                {props.employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.fullName} ({emp.email}) — {emp.status}
                  </option>
                ))}
              </select>
              {selectedEmp && (
                <div className="mt-1.5 text-[11px] text-slate-400">
                  TZ: <span className="text-slate-200">{selectedEmp.timezone}</span> · HR:{" "}
                  <span className="text-slate-200">{selectedEmp.hrSource}</span>
                  {selectedEmp.hasActiveLegalHold && (
                    <span className="ml-2 text-amber-400 font-semibold">
                      · ACTIVE LEGAL HOLD (Deletion Blocked)
                    </span>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Lifecycle Flow
              </label>
              <select
                value={workflowType}
                onChange={(e) => setWorkflowType(e.target.value as WorkflowType)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              >
                <option value="planned_resignation">Planned Resignation (Notice + Cutoff)</option>
                <option value="immediate_termination">
                  Immediate Termination (Kill-Switch)
                </option>
                <option value="contractor_expiration">Contractor / Temp Expiration</option>
                <option value="internal_transfer">Internal Transfer / Role Change (Mover)</option>
                <option value="leave_of_absence">Leave of Absence (Freeze &amp; Preserve)</option>
                <option value="rehire_reassemble">Rehire Restoration (Reassemble Snapshot)</option>
                <option value="legal_hold_freeze">Legal Hold Freeze &amp; Custody Seal</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Data Handoff Delegate Email (Drive/Mail/Zoom)
              </label>
              <input
                type="email"
                value={delegateEmail}
                onChange={(e) => setDelegateEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                placeholder="manager@company.io"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Account Deletion Holding Period (days)
              </label>
              <input
                type="number"
                min={0}
                max={365}
                value={holdingDays}
                onChange={(e) => setHoldingDays(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          {(workflowType === "planned_resignation" ||
            workflowType === "contractor_expiration") && (
            <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-800 bg-slate-900/40 p-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">Cutoff Date</label>
                <input
                  type="date"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  Local Cutoff Time ({selectedEmp?.timezone ?? "UTC"})
                </label>
                <input
                  type="time"
                  value={cutoffLocalTime}
                  onChange={(e) => setCutoffLocalTime(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                />
              </div>
            </div>
          )}

          {workflowType === "internal_transfer" && (
            <div className="space-y-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3">
              <div className="text-xs font-semibold text-cyan-300">
                Mover Role Entitlement Delta (Preserves Core Logins)
              </div>
              <input
                type="text"
                value={moverNewDept}
                onChange={(e) => setMoverNewDept(e.target.value)}
                placeholder="New Department"
                className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  value={moverRemoveGroups}
                  onChange={(e) => setMoverRemoveGroups(e.target.value)}
                  placeholder="Groups/channels to remove"
                  className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                />
                <input
                  type="text"
                  value={moverAddGroups}
                  onChange={(e) => setMoverAddGroups(e.target.value)}
                  placeholder="Groups/channels to provision"
                  className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                />
              </div>
            </div>
          )}

          {workflowType === "leave_of_absence" && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
              <label className="block text-xs text-slate-300 mb-1">
                Optional Scheduled Resume Date (Auto-Reactivation)
              </label>
              <input
                type="date"
                value={resumeDate}
                onChange={(e) => setResumeDate(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
              />
            </div>
          )}

          <div className="flex flex-col gap-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoWipe}
                onChange={(e) => setAutoWipe(e.target.checked)}
                className="rounded border-slate-600"
              />
              Trigger remote MDM Device Wipe (requires Dual-Control if enabled; defaults to Lock)
            </label>

            {props.breakGlassEnabled && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-rose-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={breakGlassUsed}
                    onChange={(e) => setBreakGlassUsed(e.target.checked)}
                  />
                  <ShieldAlert className="w-4 h-4" />
                  Use Break-Glass Emergency Override (high-severity security audit logged)
                </label>
                {breakGlassUsed && (
                  <input
                    type="text"
                    required
                    value={breakGlassReason}
                    onChange={(e) => setBreakGlassReason(e.target.value)}
                    placeholder="Mandatory incident / executive authorization reference..."
                    className="w-full rounded border border-rose-500/40 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={props.onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !employeeId}
              className="rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 px-5 py-2 text-sm font-semibold text-slate-950"
            >
              {submitting ? "Dispatching..." : "Dispatch Durable Workflow"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
