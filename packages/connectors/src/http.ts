import crypto from "node:crypto";
import type { ConnectorActionOutcome, ConnectorContext } from "./types";

export interface HttpResponse<T = unknown> {
  ok: boolean;
  status: number;
  headers: Headers;
  data: T;
  rawText: string;
}

export async function connectorFetch<T = unknown>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<HttpResponse<T>> {
  const { timeoutMs = 10_000, ...rest } = init;
  const response = await fetch(url, {
    ...rest,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rawText = await response.text();
  let data: unknown = rawText;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    data: data as T,
    rawText,
  };
}

export function resolveBaseUrl(
  ctx: ConnectorContext,
  defaultLiveUrl: string
): string {
  const custom = typeof ctx.config.baseUrl === "string" ? ctx.config.baseUrl.trim() : "";
  if (custom) {
    return custom.replace(/\/+$/, "");
  }
  if (ctx.mode === "sandbox") {
    const sandboxBase = (
      process.env.SANDBOX_HARNESS_URL ?? "http://127.0.0.1:4010"
    ).replace(/\/+$/, "");
    return `${sandboxBase}/${ctx.provider}`;
  }
  return defaultLiveUrl.replace(/\/+$/, "");
}

export function requireCredentials(
  ctx: ConnectorContext,
  requiredFields: string[]
): { ok: true; creds: Record<string, string> } | { ok: false; outcome: ConnectorActionOutcome } {
  if (!ctx.credentials) {
    return {
      ok: false,
      outcome: {
        outcome: "manual_required",
        summary: `${ctx.provider} credentials are not configured`,
        manualInstructions: `Configure ${ctx.provider} credentials in Integration Hub, or execute this step manually in the ${ctx.provider} admin console.`,
        details: { reason: "CONNECTOR_NOT_CONFIGURED", provider: ctx.provider },
      },
    };
  }
  if (ctx.mode === "read_only_discovery") {
    return {
      ok: false,
      outcome: {
        outcome: "manual_required",
        summary: `${ctx.provider} is in Read-Only Discovery mode (writes blocked)`,
        manualInstructions: `Switch ${ctx.provider} from Read-Only Discovery mode to Live mode to automate revocation, or disable ${ctx.provider} access manually.`,
        details: { reason: "READ_ONLY_DISCOVERY_MODE", provider: ctx.provider },
      },
    };
  }

  const out: Record<string, string> = {};
  for (const field of requiredFields) {
    const val = ctx.credentials[field];
    if (typeof val !== "string" || !val.trim()) {
      return {
        ok: false,
        outcome: {
          outcome: "fatal_error",
          error: `Missing required credential field "${field}" for ${ctx.provider}`,
          details: { missingField: field },
        },
      };
    }
    out[field] = val.trim();
  }
  return { ok: true, creds: out };
}

export function formatOutcomeMessage(outcome: ConnectorActionOutcome): string {
  if (outcome.outcome === "succeeded" || outcome.outcome === "manual_required") {
    return outcome.summary;
  }
  return outcome.error;
}

export function classifyHttpFailure(
  provider: string,
  res: HttpResponse<unknown>,
  action: string
): ConnectorActionOutcome {
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers.get("retry-after") ?? "2");
    return {
      outcome: "retryable_error",
      error: `${provider} rate limit exceeded during ${action} (HTTP 429)`,
      retryAfterMs: Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 2000,
      details: { status: 429, body: res.data },
    };
  }
  if (res.status >= 500) {
    return {
      outcome: "retryable_error",
      error: `${provider} upstream transient error HTTP ${res.status} during ${action}`,
      retryAfterMs: 3000,
      details: { status: res.status, body: res.data },
    };
  }
  return {
    outcome: "fatal_error",
    error: `${provider} API rejected ${action} with HTTP ${res.status}: ${res.rawText.slice(0, 300)}`,
    details: { status: res.status, body: res.data },
  };
}

/**
 * Generates AWS Signature Version 4 headers for IAM / IdentityStore REST/Query requests.
 */
export function signAwsSigV4(params: {
  method: string;
  url: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  body: string;
  contentType?: string;
  amzTarget?: string;
}): Record<string, string> {
  const parsed = new URL(params.url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto
    .createHash("sha256")
    .update(params.body, "utf8")
    .digest("hex");

  const headersMap: Record<string, string> = {
    host: parsed.host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
  };
  if (params.contentType) {
    headersMap["content-type"] = params.contentType;
  }
  if (params.amzTarget) {
    headersMap["x-amz-target"] = params.amzTarget;
  }
  if (params.sessionToken) {
    headersMap["x-amz-security-token"] = params.sessionToken;
  }

  const sortedKeys = Object.keys(headersMap).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${headersMap[k]!.trim()}\n`)
    .join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    params.method.toUpperCase(),
    parsed.pathname || "/",
    parsed.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");

  const hmac = (key: Buffer | string, data: string) =>
    crypto.createHmac("sha256", key).update(data, "utf8").digest();

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, params.region);
  const kService = hmac(kRegion, params.service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  return {
    ...headersMap,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
