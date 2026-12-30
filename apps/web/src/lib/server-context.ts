import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import IORedis from "ioredis";
import { z, ZodError } from "zod";
import {
  authenticateApiKey,
  authenticateSessionToken,
  AuthError,
  authorizeAction,
  getDb,
  loadWorkspaceEnv,
  type AuthenticatedContext,
  type Permission,
} from "@exitseal/db";
import {
  BullMqDispatcher,
  createRedisConnection,
  InProcessDispatcher,
  type QueueDispatcher,
} from "@exitseal/workflow";

loadWorkspaceEnv();

export const SESSION_COOKIE_NAME = "exitseal_session";

let sharedRedis: IORedis | null = null;
let sharedDispatcher: QueueDispatcher | null = null;
const memoryRateLimits = new Map<string, { count: number; expiresAt: number }>();

export function isRedisConfigured(): boolean {
  return (
    Boolean(process.env.REDIS_URL?.trim()) &&
    process.env.EXITSEAL_QUEUE_MODE !== "inprocess"
  );
}

export function getRedis(): IORedis | null {
  if (!isRedisConfigured()) return null;
  if (!sharedRedis) {
    sharedRedis = createRedisConnection();
  }
  return sharedRedis;
}

export function getQueueDispatcher(): QueueDispatcher {
  if (!sharedDispatcher) {
    const redis = getRedis();
    sharedDispatcher = redis
      ? new BullMqDispatcher(redis)
      : new InProcessDispatcher();
  }
  return sharedDispatcher;
}

export async function resetRuntimeDispatchers(): Promise<void> {
  sharedDispatcher = null;
  if (sharedRedis) {
    const prev = sharedRedis;
    sharedRedis = null;
    await prev.quit().catch(() => prev.disconnect());
  }
}

export function extractClientIp(req?: NextRequest | Request): string {
  if (!req) return "127.0.0.1";
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || "127.0.0.1";
  return req.headers.get("x-real-ip")?.trim() || "127.0.0.1";
}

function enforceMemoryRateLimit(
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number
): { allowed: boolean; remaining: number } {
  const now = Date.now();
  if (memoryRateLimits.size > 5000) {
    for (const [k, v] of memoryRateLimits) {
      if (v.expiresAt <= now) memoryRateLimits.delete(k);
    }
  }
  const existing = memoryRateLimits.get(bucketKey);
  if (!existing || existing.expiresAt <= now) {
    memoryRateLimits.set(bucketKey, {
      count: 1,
      expiresAt: now + windowSeconds * 1000,
    });
    return { allowed: true, remaining: Math.max(0, maxAttempts - 1) };
  }
  existing.count += 1;
  return {
    allowed: existing.count <= maxAttempts,
    remaining: Math.max(0, maxAttempts - existing.count),
  };
}

export async function enforceRateLimit(
  bucketKey: string,
  maxAttempts = 20,
  windowSeconds = 900
): Promise<{ allowed: boolean; remaining: number }> {
  const redis = getRedis();
  if (!redis) {
    return enforceMemoryRateLimit(bucketKey, maxAttempts, windowSeconds);
  }
  try {
    const prefix = process.env.BULLMQ_PREFIX?.trim() || "exitseal";
    const key = `${prefix}:ratelimit:${bucketKey}`;
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
    return {
      allowed: count <= maxAttempts,
      remaining: Math.max(0, maxAttempts - count),
    };
  } catch {
    return enforceMemoryRateLimit(bucketKey, maxAttempts, windowSeconds);
  }
}

export async function resolveAuthContext(
  req?: NextRequest | Request
): Promise<AuthenticatedContext> {
  const db = getDb();
  const ip = extractClientIp(req);

  const authHeader = req?.headers.get("authorization");
  const apiKeyHeader =
    req?.headers.get("x-api-key") ??
    (authHeader?.startsWith("Bearer es_live_") ||
    authHeader?.startsWith("Bearer ob_live_")
      ? authHeader.slice(7).trim()
      : null);

  if (apiKeyHeader) {
    return authenticateApiKey(db, apiKeyHeader, ip);
  }

  let rawCookieToken: string | undefined;
  if (req && "cookies" in req && typeof req.cookies?.get === "function") {
    rawCookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  } else {
    const store = await cookies();
    rawCookieToken = store.get(SESSION_COOKIE_NAME)?.value;
  }

  if (!rawCookieToken) {
    throw new AuthError(401, "UNAUTHORIZED", "Authentication required");
  }

  return authenticateSessionToken(db, rawCookieToken, ip);
}

export async function requireAuthorized(
  req: NextRequest | Request,
  permission?: Permission,
  options?: { allowPreMfaEnrollment?: boolean }
): Promise<AuthenticatedContext> {
  const ctx = await resolveAuthContext(req);
  if (permission) {
    authorizeAction(ctx, permission, options);
  }
  return ctx;
}

export function assertUuidParam(id: string, label = "id"): string {
  const parsed = z.string().uuid().safeParse(id);
  if (!parsed.success) {
    throw new AuthError(400, "INVALID_ID", `Invalid UUID for ${label}`);
  }
  return parsed.data;
}

export function jsonError(err: unknown) {
  if (err instanceof AuthError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.status }
    );
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      { status: 400 }
    );
  }
  const msg = err instanceof Error ? err.message : "Unexpected server error";
  const status =
    /not found/i.test(msg)
      ? 404
      : /blocked|policy|violation|duplicate|required|cannot/i.test(msg)
        ? 400
        : 500;
  return NextResponse.json({ error: msg }, { status });
}
