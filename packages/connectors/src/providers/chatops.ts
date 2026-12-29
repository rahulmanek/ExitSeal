import crypto from "node:crypto";
import {
  classifyHttpFailure,
  connectorFetch,
  requireCredentials,
  resolveBaseUrl,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorAdapter,
  ConnectorContext,
  ConnectorEmployeeTarget,
} from "../types";

export function verifySlackInteractiveSignature(params: {
  signingSecret: string;
  timestampHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
}): boolean {
  if (!params.signingSecret || !params.timestampHeader || !params.signatureHeader) {
    return false;
  }
  const ts = Number(params.timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
    return false;
  }
  const sigBasestring = `v0:${params.timestampHeader}:${params.rawBody}`;
  const expected =
    "v0=" +
    crypto
      .createHmac("sha256", params.signingSecret)
      .update(sigBasestring, "utf8")
      .digest("hex");
  const a = Buffer.from(params.signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const slackChatopsConnector: ConnectorAdapter = {
  provider: "slack_chatops",
  displayName: "Slack ChatOps Approvals",
  category: "chatops",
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
      return { ok: false, status: "unconfigured", message: "Slack Bot token / Webhook not configured" };
    }
    const check = requireCredentials(ctx, ["botToken"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing Slack botToken" };
    const base = resolveBaseUrl(ctx, "https://slack.com");
    const res = await connectorFetch<{ ok?: boolean }>(`${base}/api/auth.test`, {
      method: "POST",
      headers: { Authorization: `Bearer ${check.creds.botToken}` },
    });
    if (!res.ok || res.data.ok === false) {
      return { ok: false, status: "error", message: `Slack auth.test failed (HTTP ${res.status})` };
    }
    return { ok: true, status: "connected", message: "Slack ChatOps bot connected" };
  },
  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["botToken"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, "https://slack.com");
    const channel = String(ctx.config.approvalChannelId ?? "#it-offboarding-approvals");
    const res = await connectorFetch<{ ok?: boolean; ts?: string }>(
      `${base}/api/chat.postMessage`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${check.creds.botToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          channel,
          text: `Offboarding action requested for ${target.fullName} (${target.email})`,
          blocks: [
            {
              type: "section",
              text: {
                type: "mrkdwn",
                text: `*ExitSeal Approval Gate*\nEmployee: *${target.fullName}* (${target.email})\nAction: \`${action}\``,
              },
            },
            {
              type: "actions",
              elements: [
                { type: "button", text: { type: "plain_text", text: "Approve" }, style: "primary", action_id: "exitseal_approve", value: target.employeeId },
                { type: "button", text: { type: "plain_text", text: "Reject" }, style: "danger", action_id: "exitseal_reject", value: target.employeeId },
              ],
            },
          ],
        }),
      }
    );
    if (!res.ok || res.data.ok === false) return classifyHttpFailure("slack_chatops", res, action);
    return {
      outcome: "succeeded",
      summary: `Posted interactive approval request to Slack channel ${channel}`,
      details: { channel, ts: res.data.ts ?? "posted" },
    };
  },
};

export const teamsChatopsConnector: ConnectorAdapter = {
  provider: "teams_chatops",
  displayName: "Microsoft Teams Adaptive Cards",
  category: "chatops",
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
    if (!ctx.credentials?.webhookUrl) {
      return { ok: false, status: "unconfigured", message: "Teams incoming webhook URL not configured" };
    }
    return { ok: true, status: "connected", message: "Microsoft Teams webhook URL configured" };
  },
  async executeAction(ctx, action, target) {
    const check = requireCredentials(ctx, ["webhookUrl"]);
    if (!check.ok) return check.outcome;
    const targetUrl =
      ctx.mode === "sandbox"
        ? `${resolveBaseUrl(ctx, "https://teams.webhook.local")}/adaptive-card`
        : check.creds.webhookUrl!;
    const res = await connectorFetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "message",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              type: "AdaptiveCard",
              version: "1.4",
              body: [
                { type: "TextBlock", text: "ExitSeal Approval Request", weight: "Bolder" },
                { type: "TextBlock", text: `${target.fullName} (${target.email}) — ${action}` },
              ],
            },
          },
        ],
      }),
    });
    if (!res.ok) return classifyHttpFailure("teams_chatops", res, action);
    return {
      outcome: "succeeded",
      summary: `Sent Microsoft Teams Adaptive Card notification for ${target.email}`,
      details: { delivered: true },
    };
  },
};

export const jiraTicketingConnector: ConnectorAdapter = {
  provider: "jira_ticketing",
  displayName: "Jira ITSM Fallback Tickets",
  category: "ticketing",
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
      return { ok: false, status: "unconfigured", message: "Jira ITSM credentials not configured" };
    }
    const check = requireCredentials(ctx, ["email", "apiToken"]);
    if (!check.ok) return { ok: false, status: "error", message: "Missing Jira email/apiToken" };
    const base = resolveBaseUrl(ctx, String(ctx.config.jiraUrl ?? "https://company.atlassian.net"));
    const res = await connectorFetch(`${base}/rest/api/3/myself`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${check.creds.email}:${check.creds.apiToken}`).toString("base64")}`,
      },
    });
    if (!res.ok) return { ok: false, status: "error", message: `Jira API HTTP ${res.status}` };
    return { ok: true, status: "connected", message: "Connected to Jira REST v3 API" };
  },
  async executeAction(ctx, action, target) {
    const check = requireCredentials(ctx, ["email", "apiToken"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, String(ctx.config.jiraUrl ?? "https://company.atlassian.net"));
    const projectKey = String(ctx.config.projectKey ?? "IT");
    const res = await connectorFetch<{ key?: string }>(`${base}/rest/api/3/issue`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${check.creds.email}:${check.creds.apiToken}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          project: { key: projectKey },
          summary: `[ExitSeal] Manual remediation / asset handoff for ${target.fullName} (${target.email})`,
          issuetype: { name: "Task" },
        },
      }),
    });
    if (!res.ok) return classifyHttpFailure("jira_ticketing", res, action);
    return {
      outcome: "succeeded",
      summary: `Created Jira fallback ticket ${res.data.key ?? "IT-NEW"} for ${target.email}`,
      details: { ticketKey: res.data.key ?? "IT-NEW" },
    };
  },
};

export const serviceNowConnector: ConnectorAdapter = {
  provider: "servicenow",
  displayName: "ServiceNow ITSM Fallback",
  category: "ticketing",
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
      return { ok: false, status: "unconfigured", message: "ServiceNow credentials not configured" };
    }
    return { ok: true, status: "connected", message: "ServiceNow Table API configured" };
  },
  async executeAction(ctx, action, target) {
    const check = requireCredentials(ctx, ["bearerToken"]);
    if (!check.ok) return check.outcome;
    const base = resolveBaseUrl(ctx, String(ctx.config.instanceUrl ?? "https://company.service-now.com"));
    const res = await connectorFetch<{ result?: { number?: string } }>(
      `${base}/api/now/table/incident`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${check.creds.bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          short_description: `[ExitSeal] Manual offboarding task for ${target.email}`,
          urgency: "2",
        }),
      }
    );
    if (!res.ok) return classifyHttpFailure("servicenow", res, action);
    return {
      outcome: "succeeded",
      summary: `Created ServiceNow ticket ${res.data.result?.number ?? "INC-NEW"}`,
      details: { ticketNumber: res.data.result?.number ?? "INC-NEW" },
    };
  },
};
