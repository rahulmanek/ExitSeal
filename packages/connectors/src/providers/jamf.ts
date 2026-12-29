import crypto from "node:crypto";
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

async function acquireJamfToken(ctx: ConnectorContext): Promise<
  | { ok: true; bearerToken: string; baseUrl: string }
  | { ok: false; outcome: ConnectorActionOutcome }
> {
  if (ctx.credentials?.bearerToken && typeof ctx.credentials.bearerToken === "string") {
    return {
      ok: true,
      bearerToken: ctx.credentials.bearerToken,
      baseUrl: resolveBaseUrl(ctx, String(ctx.config.jamfUrl ?? "https://company.jamfcloud.com")),
    };
  }
  const check = requireCredentials(ctx, ["clientId", "clientSecret"]);
  if (!check.ok) return check;
  const baseUrl = resolveBaseUrl(
    ctx,
    String(ctx.config.jamfUrl ?? "https://company.jamfcloud.com")
  );
  const res = await connectorFetch<{ access_token?: string }>(
    `${baseUrl}/api/oauth/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: check.creds.clientId!,
        client_secret: check.creds.clientSecret!,
      }).toString(),
    }
  );
  if (!res.ok || !res.data.access_token) {
    return { ok: false, outcome: classifyHttpFailure("jamf", res, "jamf_oauth_token") };
  }
  return { ok: true, bearerToken: res.data.access_token, baseUrl };
}

export const jamfConnector: ConnectorAdapter = {
  provider: "jamf",
  displayName: "Jamf Pro MDM",
  category: "mdm",
  defaultCapabilities: {
    supportsApiDeactivate: false,
    supportsSessionRevoke: false,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: true,
    rateLimitRps: 5,
    requiredScopes: ["Send Computer Erase Command", "Send Computer Lock Command"],
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return { ok: false, status: "unconfigured", message: "Jamf Pro API client credentials not configured" };
    }
    const auth = await acquireJamfToken(ctx);
    if (!auth.ok) {
      return {
        ok: false,
        status: "error",
        message: formatOutcomeMessage(auth.outcome),
      };
    }
    const res = await connectorFetch(`${auth.baseUrl}/api/v1/computers-inventory?page=0&page-size=1`, {
      headers: { Authorization: `Bearer ${auth.bearerToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: "error", message: `Jamf Pro API returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to Jamf Pro Modern v1 Inventory API",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const auth = await acquireJamfToken(ctx);
    if (!auth.ok) return auth.outcome;
    const headers = {
      Authorization: `Bearer ${auth.bearerToken}`,
      "Content-Type": "application/json",
    };

    const compId = target.mdmDeviceId;
    if (!compId) {
      return {
        outcome: "manual_required",
        summary: `No Jamf Pro computer ID mapped for ${target.email}`,
        manualInstructions: `Search Jamf Pro Computers for serial "${target.deviceSerial ?? "unknown"}" and send Lock or Erase command.`,
        details: { missingField: "mdmDeviceId" },
      };
    }

    const pin = target.wipePin ?? String(crypto.randomInt(100000, 999999));

    if (action === "wipe_device") {
      // Modern Jamf Pro v1 endpoint (avoids deprecated Classic EraseDevice PIN-lock bug)
      const res = await connectorFetch<{ commandUuid?: string }>(
        `${auth.baseUrl}/api/v1/computer-inventory/${encodeURIComponent(compId)}/erase`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ pin }),
        }
      );
      if (!res.ok) return classifyHttpFailure("jamf", res, action);
      return {
        outcome: "succeeded",
        summary: `Sent Jamf Pro Erase All Content & Settings command to Mac ${compId} (serial: ${target.deviceSerial ?? "N/A"})`,
        details: {
          compId,
          serialNumber: target.deviceSerial ?? null,
          commandUuid: res.data.commandUuid ?? `jamf-cmd-${Date.now()}`,
          recoveryPinHint: `****${pin.slice(-2)}`,
          pinForCustody: pin,
        },
      };
    }

    if (action === "lock_device") {
      const res = await connectorFetch<{ commandUuid?: string }>(
        `${auth.baseUrl}/api/v2/mdm/commands`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            clientData: [{ managementId: compId }],
            commandData: { commandType: "DEVICE_LOCK", pin },
          }),
        }
      );
      if (!res.ok) return classifyHttpFailure("jamf", res, action);
      return {
        outcome: "succeeded",
        summary: `Sent Jamf Pro remote device lock to ${compId} (serial: ${target.deviceSerial ?? "N/A"})`,
        details: {
          compId,
          serialNumber: target.deviceSerial ?? null,
          commandUuid: res.data.commandUuid ?? `jamf-lock-${Date.now()}`,
          pinForCustody: pin,
        },
      };
    }

    return {
      outcome: "manual_required",
      summary: `Jamf action ${action} not supported`,
      manualInstructions: `Perform ${action} manually in Jamf Pro.`,
      details: { action },
    };
  },
};
