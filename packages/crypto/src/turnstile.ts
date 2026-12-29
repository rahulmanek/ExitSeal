export interface TurnstileVerificationResult {
  configured: boolean;
  verified: boolean;
  reason?: string;
}

/**
 * Real Cloudflare Turnstile CAPTCHA verification when TURNSTILE_SECRET_KEY is configured.
 * Never fakes verification: if unconfigured, reports `configured: false` honestly.
 */
export async function verifyTurnstileToken(
  token: string | undefined,
  remoteIp?: string
): Promise<TurnstileVerificationResult> {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secretKey) {
    return {
      configured: false,
      verified: true,
      reason: "Turnstile secret key not configured on this deployment",
    };
  }

  if (!token) {
    return {
      configured: true,
      verified: false,
      reason: "Missing CAPTCHA challenge token",
    };
  }

  const body = new URLSearchParams({
    secret: secretKey,
    response: token,
  });
  if (remoteIp) {
    body.set("remoteip", remoteIp);
  }

  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    return {
      configured: true,
      verified: false,
      reason: `Turnstile verification HTTP ${response.status}`,
    };
  }

  const payload = (await response.json()) as { success?: boolean; "error-codes"?: string[] };
  if (payload.success === true) {
    return { configured: true, verified: true };
  }

  return {
    configured: true,
    verified: false,
    reason: `Turnstile rejected token: ${(payload["error-codes"] ?? ["unknown"]).join(", ")}`,
  };
}
