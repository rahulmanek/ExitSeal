import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { verifyTurnstileToken } from "@exitseal/crypto";
import { getDb, loginWithPassword } from "@exitseal/db";
import {
  enforceRateLimit,
  extractClientIp,
  jsonError,
  SESSION_COOKIE_NAME,
} from "@/lib/server-context";

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  tenantSlug: z.string().optional(),
  turnstileToken: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const body = LoginSchema.parse(await req.json());

    const rl = await enforceRateLimit(`login:${ip}:${body.email.toLowerCase()}`, 15, 900);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts; try again later", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }

    const captcha = await verifyTurnstileToken(body.turnstileToken, ip);
    if (!captcha.verified) {
      return NextResponse.json(
        { error: captcha.reason ?? "CAPTCHA verification failed", code: "CAPTCHA_FAILED" },
        { status: 400 }
      );
    }

    const db = getDb();
    const result = await loginWithPassword(db, {
      email: body.email,
      password: body.password,
      tenantSlug: body.tenantSlug,
      ipAddress: ip,
      userAgent: req.headers.get("user-agent") ?? "",
    });

    const response = NextResponse.json({
      user: result.user,
      requiresMfaChallenge: result.requiresMfaChallenge,
      requiresMfaEnrollment: result.requiresMfaEnrollment,
    });

    response.cookies.set(SESSION_COOKIE_NAME, result.rawSessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && process.env.ALLOW_INSECURE_LOCAL_COOKIE !== "true",
      path: "/",
      maxAge: 60 * 60 * 12,
    });

    return response;
  } catch (err) {
    return jsonError(err);
  }
}
