import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@exitseal/db";
import { getRedis, isRedisConfigured } from "@/lib/server-context";

export async function GET() {
  let dbOk = false;
  const redisEnabled = isRedisConfigured();
  let redisOk = !redisEnabled;

  try {
    await getDb().execute(sql`SELECT 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }

  if (redisEnabled) {
    try {
      const redis = getRedis();
      redisOk = redis ? (await redis.ping()) === "PONG" : false;
    } catch {
      redisOk = false;
    }
  }

  const healthy = dbOk && redisOk;
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      service: "exitseal-web",
      queueMode: redisEnabled ? "bullmq-redis" : "in-process",
      checks: {
        postgres: dbOk,
        redis: redisEnabled ? redisOk : "not_required",
      },
      deploymentMode:
        process.env.EXITSEAL_DEPLOYMENT_MODE ??
        process.env.OFFBOARD_DEPLOYMENT_MODE ??
        "multi_tenant",
      turnstileConfigured: Boolean(process.env.TURNSTILE_SECRET_KEY),
      sandboxHarnessEnabled:
        (process.env.EXITSEAL_ENABLE_SANDBOX_TARGETS ??
          process.env.OFFBOARD_ENABLE_SANDBOX_TARGETS) === "true",
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 }
  );
}
