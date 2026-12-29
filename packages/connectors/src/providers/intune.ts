import {
  classifyHttpFailure,
  connectorFetch,
  formatOutcomeMessage,
  requireCredentials,
  resolveBaseUrl,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorActionOutcome,
  ConnectorAdapter,
  ConnectorContext,
  ConnectorEmployeeTarget,
} from "../types";

async function acquireIntraGraphToken(ctx: ConnectorContext): Promise<
  | { ok: true; accessToken: string; graphBase: string }
  | { ok: false; outcome: ConnectorActionOutcome }
> {
  if (ctx.credentials?.accessToken && typeof ctx.credentials.accessToken === "string") {
    return {
      ok: true,
      accessToken: ctx.credentials.accessToken,
      graphBase: resolveBaseUrl(ctx, "https://graph.microsoft.com"),
    };
  }
  const check = requireCredentials(ctx, ["tenantDirectoryId", "clientId", "clientSecret"]);
  if (!check.ok) return check;
  const tokenBase =
    ctx.mode === "sandbox"
      ? resolveBaseUrl(ctx, "https://login.microsoftonline.com")
      : "https://login.microsoftonline.com";
  const res = await connectorFetch<{ access_token?: string }>(
    `${tokenBase}/${encodeURIComponent(check.creds.tenantDirectoryId!)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: check.creds.clientId!,
        client_secret: check.creds.clientSecret!,
        grant_type: "client_credentials",
        scope: "https://graph.microsoft.com/.default",
      }).toString(),
    }
  );
  if (!res.ok || !res.data.access_token) {
    return { ok: false, outcome: classifyHttpFailure("intune", res, "oauth_token") };
  }
  return {
    ok: true,
    accessToken: res.data.access_token,
    graphBase: resolveBaseUrl(ctx, "https://graph.microsoft.com"),
  };
}

export const intuneConnector: ConnectorAdapter = {
  provider: "intune",
  displayName: "Microsoft Intune MDM",
  category: "mdm",
  defaultCapabilities: {
    supportsApiDeactivate: false,
    supportsSessionRevoke: false,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: true,
    rateLimitRps: 5,
    requiredScopes: [
      "DeviceManagementManagedDevices.PrivilegedOperations.All",
      "DeviceManagementManagedDevices.ReadWrite.All",
    ],
    manualFallbackReason:
      "If Intune Multi-Admin Approval (MAA) is enabled, automated app-only wipe/retire returns HTTP 403 and requires a second Intune admin approval in MEM.",
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Microsoft Intune credentials not configured" };
    }
    const auth = await acquireIntraGraphToken(ctx);
    if (!auth.ok) {
      return {
        ok: false,
        status: "error",
        message: formatOutcomeMessage(auth.outcome),
      };
    }
    const res = await connectorFetch(`${auth.graphBase}/v1.0/deviceManagement/managedDevices?$top=1`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Intune Graph returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to Microsoft Intune Device Management API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const auth = await acquireIntraGraphToken(ctx);
    if (!auth.ok) return auth.outcome;
    const headers = {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
    };

    const deviceId = target.mdmDeviceId;
    if (!deviceId) {
      return {
        outcome: "manual_required",
        summary: `No Intune managedDeviceId associated with ${target.email}`,
        manualInstructions: `Search Intune Admin Center -> Devices by serial "${target.deviceSerial ?? "unknown"}" and trigger Retire or Wipe.`,
        details: { missingField: "mdmDeviceId" },
      };
    }

    const endpoint =
      action === "wipe_device"
        ? "wipe"
        : action === "lock_device"
          ? "remoteLock"
          : "retire";

    const res = await connectorFetch(
      `${auth.graphBase}/v1.0/deviceManagement/managedDevices/${encodeURIComponent(deviceId)}/${endpoint}`,
      {
        method: "POST",
        headers,
        body:
          endpoint === "wipe"
            ? JSON.stringify({ keepEnrollmentData: false, keepUserData: false })
            : JSON.stringify({}),
      }
    );

    if (res.status === 403) {
      return {
        outcome: "manual_required",
        summary: `Intune ${endpoint} blocked by Multi-Admin Approval (MAA) or missing privileged scope (HTTP 403)`,
        manualInstructions: `Approve the pending Intune ${endpoint} request for device ${deviceId} (serial: ${target.deviceSerial ?? "N/A"}) inside Microsoft Intune Admin Center -> Tenant Administration -> Multi-Admin Approval.`,
        details: { maaBlocked: true, status: 403, deviceId, endpoint },
      };
    }

    if (!res.ok) return classifyHttpFailure("intune", res, action);

    return {
      outcome: "succeeded",
      summary: `Issued Intune ${endpoint} command to device ${deviceId} (serial: ${target.deviceSerial ?? "N/A"})`,
      details: { deviceId, endpoint, serialNumber: target.deviceSerial ?? null },
    };
  },
};
