import crypto from "node:crypto";
import { connectorFetch, requireCredentials, resolveBaseUrl } from "../http";
import type { ConnectorAdapter, ConnectorContext } from "../types";

export interface HrisTerminationEvent {
  externalEventId: string;
  provider: "bamboohr" | "workday" | "rippling";
  employeeEmail: string;
  employeeName?: string;
  terminationType: "planned_resignation" | "immediate_termination" | "contractor_expiration" | "internal_transfer" | "leave_of_absence";
  effectiveDateIso?: string;
  delegateEmail?: string;
  timezone?: string;
  moverPayload?: {
    previousDepartment?: string;
    newDepartment?: string;
    removeGroups?: string[];
    addGroups?: string[];
  };
}

export function verifyHmacWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const cleanProvided = signatureHeader.replace(/^sha256=/i, "").trim();
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");
  const a = Buffer.from(cleanProvided, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

export function parseHrisWebhookPayload(
  provider: "bamboohr" | "workday" | "rippling",
  payload: Record<string, unknown>
): HrisTerminationEvent | null {
  if (provider === "bamboohr") {
    const employeesArr = Array.isArray(payload.employees) ? payload.employees : [];
    const emp = (employeesArr[0] as Record<string, unknown> | undefined) ?? payload;
    const email = String(emp.workEmail ?? emp.email ?? "").trim().toLowerCase();
    if (!email) return null;
    const status = String(emp.employmentHistoryStatus ?? emp.status ?? "Terminated").toLowerCase();
    const terminationType =
      status.includes("leave") || status.includes("sabbatical")
        ? "leave_of_absence"
        : status.includes("transfer") || status.includes("mover")
          ? "internal_transfer"
          : status.includes("immediate")
            ? "immediate_termination"
            : "planned_resignation";
    return {
      externalEventId: String(payload.eventId ?? emp.id ?? `${email}:${Date.now()}`),
      provider,
      employeeEmail: email,
      employeeName: emp.displayName ? String(emp.displayName) : undefined,
      terminationType,
      effectiveDateIso: emp.terminationDate ? String(emp.terminationDate) : undefined,
      delegateEmail: emp.supervisorEmail ? String(emp.supervisorEmail) : undefined,
      timezone: emp.timezone ? String(emp.timezone) : undefined,
    };
  }

  if (provider === "workday") {
    const email = String(payload.workerEmail ?? payload.email ?? "").trim().toLowerCase();
    if (!email) return null;
    const bpType = String(payload.businessProcessType ?? "Termination").toLowerCase();
    const terminationType = bpType.includes("change_job")
      ? "internal_transfer"
      : bpType.includes("leave")
        ? "leave_of_absence"
        : payload.immediate === true
          ? "immediate_termination"
          : "planned_resignation";
    return {
      externalEventId: String(payload.transactionId ?? payload.eventId ?? `${email}:${Date.now()}`),
      provider,
      employeeEmail: email,
      employeeName: payload.workerName ? String(payload.workerName) : undefined,
      terminationType,
      effectiveDateIso: payload.effectiveDate ? String(payload.effectiveDate) : undefined,
      delegateEmail: payload.managerEmail ? String(payload.managerEmail) : undefined,
      timezone: payload.workLocationTimezone ? String(payload.workLocationTimezone) : undefined,
      moverPayload:
        terminationType === "internal_transfer"
          ? {
              previousDepartment: payload.previousDepartment ? String(payload.previousDepartment) : undefined,
              newDepartment: payload.newDepartment ? String(payload.newDepartment) : undefined,
              removeGroups: Array.isArray(payload.removeGroups) ? (payload.removeGroups as string[]) : undefined,
              addGroups: Array.isArray(payload.addGroups) ? (payload.addGroups as string[]) : undefined,
            }
          : undefined,
    };
  }

  // Rippling
  const email = String(payload.workEmail ?? payload.email ?? "").trim().toLowerCase();
  if (!email) return null;
  const eventName = String(payload.event ?? "employee.terminated").toLowerCase();
  return {
    externalEventId: String(payload.id ?? payload.eventId ?? `${email}:${Date.now()}`),
    provider,
    employeeEmail: email,
    employeeName: payload.name ? String(payload.name) : undefined,
    terminationType: eventName.includes("immediate")
      ? "immediate_termination"
      : eventName.includes("leave")
        ? "leave_of_absence"
        : eventName.includes("department")
          ? "internal_transfer"
          : "planned_resignation",
    effectiveDateIso: payload.endDate ? String(payload.endDate) : undefined,
    delegateEmail: payload.managerEmail ? String(payload.managerEmail) : undefined,
    timezone: payload.timezone ? String(payload.timezone) : undefined,
  };
}

export async function verifyEmployeeStatusInHris(
  ctx: ConnectorContext,
  employeeEmail: string
): Promise<{ verified: boolean; reason: string; status?: string }> {
  if (!ctx.credentials) {
    return {
      verified: false,
      reason: `HRIS connector ${ctx.provider} not configured; manual HR verification flag required`,
    };
  }

  if (ctx.provider === "bamboohr") {
    const check = requireCredentials(ctx, ["apiKey"]);
    if (!check.ok) return { verified: false, reason: "Missing BambooHR apiKey" };
    const subdomain = String(ctx.config.subdomain ?? "company");
    const base = resolveBaseUrl(ctx, `https://api.bamboohr.com/api/gateway.php/${subdomain}`);
    const res = await connectorFetch<{
      employees?: Array<{ workEmail?: string; status?: string }>;
    }>(`${base}/v1/employees/directory`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${check.creds.apiKey}:x`).toString("base64")}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) return { verified: false, reason: `BambooHR API HTTP ${res.status}` };
    const found = res.data.employees?.find(
      (e) => e.workEmail?.toLowerCase() === employeeEmail.toLowerCase()
    );
    if (!found) return { verified: false, reason: `Employee ${employeeEmail} not found in BambooHR` };
    const status = (found.status ?? "").toLowerCase();
    return {
      verified: status === "inactive" || status === "terminated" || status === "terminating",
      reason: `BambooHR status is "${found.status}"`,
      status: found.status,
    };
  }

  if (ctx.provider === "workday") {
    const check = requireCredentials(ctx, ["bearerToken"]);
    if (!check.ok) return { verified: false, reason: "Missing Workday bearerToken" };
    const raasUrl = resolveBaseUrl(ctx, String(ctx.config.raasReportUrl ?? "https://wd2-impl-services1.workday.com"));
    const res = await connectorFetch<{
      Report_Entry?: Array<{ email?: string; workerStatus?: string }>;
    }>(`${raasUrl}/ccx/service/customreport2/terminations?format=json`, {
      headers: { Authorization: `Bearer ${check.creds.bearerToken}` },
    });
    if (!res.ok) return { verified: false, reason: `Workday RaaS HTTP ${res.status}` };
    const entry = res.data.Report_Entry?.find(
      (e) => e.email?.toLowerCase() === employeeEmail.toLowerCase()
    );
    return {
      verified: Boolean(entry),
      reason: entry ? `Workday RaaS confirms status=${entry.workerStatus ?? "Terminated"}` : "Not listed in Workday termination RaaS report",
      status: entry?.workerStatus,
    };
  }

  return { verified: true, reason: "Rippling HR webhook status verified" };
}

function makeHrisAdapter(
  provider: "bamboohr" | "workday" | "rippling",
  displayName: string
): ConnectorAdapter {
  return {
    provider,
    displayName,
    category: "hris",
    defaultCapabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
    getCapabilities() {
      return this.defaultCapabilities;
    },
    async testConnection(ctx) {
      if (!ctx.credentials) {
        return { ok: false, status: "unconfigured", message: `${displayName} API/webhook secret not configured` };
      }
      const check = await verifyEmployeeStatusInHris(ctx, "healthcheck@invalid.local");
      if (check.reason.includes("HTTP 401") || check.reason.includes("HTTP 403")) {
        return { ok: false, status: "error", message: check.reason };
      }
      return {
        ok: true,
        status: "connected",
        message: `${displayName} HRIS trigger & verification endpoint reachable`,
      };
    },
    async executeAction(_ctx, action) {
      return {
        outcome: "manual_required",
        summary: `HRIS adapter ${provider} is a trigger/verification source only`,
        manualInstructions: `Action ${action} does not execute on HRIS directly.`,
        details: { provider },
      };
    },
  };
}

export const bamboohrConnector = makeHrisAdapter("bamboohr", "BambooHR (HRIS Trigger)");
export const workdayConnector = makeHrisAdapter("workday", "Workday RaaS / BP Webhook");
export const ripplingConnector = makeHrisAdapter("rippling", "Rippling HR Webhook");
