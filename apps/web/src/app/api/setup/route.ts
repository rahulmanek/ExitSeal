import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  closeDb,
  getDb,
  initializeWorkspace,
  isRuntimeEnvConfigured,
  isWorkspaceInitialized,
  testDatabaseConnection,
  writeWorkspaceEnvFile,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { startEmbeddedSweeper } from "@exitseal/workflow";
import {
  getQueueDispatcher,
  getRedis,
  isRedisConfigured,
  jsonError,
  resetRuntimeDispatchers,
} from "@/lib/server-context";

let migrationPromise: Promise<void> | null = null;

async function ensureSchemaMigrated(force = false) {
  if (force || !migrationPromise) {
    migrationPromise = runMigrations(getDb()).catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  await migrationPromise;
}

function checkSetupToken(provided?: string): NextResponse | null {
  const expectedToken = process.env.EXITSEAL_SETUP_TOKEN;
  if (expectedToken && provided !== expectedToken) {
    return NextResponse.json(
      { error: "Invalid setup token", code: "INVALID_SETUP_TOKEN" },
      { status: 403 }
    );
  }
  return null;
}

async function assertNotAlreadyInitialized(): Promise<boolean> {
  if (!isRuntimeEnvConfigured()) return false;
  try {
    const db = getDb();
    await ensureSchemaMigrated();
    return await isWorkspaceInitialized(db);
  } catch {
    return false;
  }
}

export async function GET() {
  const envConfigured = isRuntimeEnvConfigured();
  const redisEnabled = isRedisConfigured();

  if (!envConfigured) {
    return NextResponse.json({
      needsEnvConfig: true,
      needsSetup: true,
      dbReady: false,
      redisReady: !redisEnabled,
      queueMode: redisEnabled ? "bullmq-redis" : "in-process",
      requiresSetupToken: Boolean(process.env.EXITSEAL_SETUP_TOKEN),
      defaultAppUrl: process.env.NEXT_PUBLIC_APP_URL ?? "",
    });
  }

  try {
    const db = getDb();
    await ensureSchemaMigrated();
    const initialized = await isWorkspaceInitialized(db);

    let redisReady = !redisEnabled;
    if (redisEnabled) {
      try {
        const redis = getRedis();
        redisReady = redis ? (await redis.ping()) === "PONG" : false;
      } catch {
        redisReady = false;
      }
    }

    return NextResponse.json({
      needsEnvConfig: false,
      needsSetup: !initialized,
      dbReady: true,
      redisReady,
      queueMode: redisEnabled ? "bullmq-redis" : "in-process",
      requiresSetupToken: Boolean(process.env.EXITSEAL_SETUP_TOKEN),
      defaultAppUrl: process.env.NEXT_PUBLIC_APP_URL ?? "",
    });
  } catch (err) {
    return NextResponse.json({
      needsEnvConfig: true,
      needsSetup: true,
      dbReady: false,
      redisReady: !redisEnabled,
      queueMode: redisEnabled ? "bullmq-redis" : "in-process",
      requiresSetupToken: Boolean(process.env.EXITSEAL_SETUP_TOKEN),
      error: err instanceof Error ? err.message : "Database not reachable",
    });
  }
}

const TestDbSchema = z.object({
  action: z.literal("test_db"),
  databaseUrl: z.string().min(10),
  setupToken: z.string().optional(),
});

const SaveConfigSchema = z.object({
  action: z.literal("save_config"),
  databaseUrl: z.string().min(10),
  queueMode: z.enum(["inprocess", "bullmq"]).default("inprocess"),
  redisUrl: z.string().optional(),
  appUrl: z.string().optional(),
  setupToken: z.string().optional(),
});

const CreateWorkspaceSchema = z.object({
  action: z.literal("create_workspace").optional(),
  organizationName: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, "Use lowercase letters, numbers, and hyphens only"),
  dataRegion: z
    .enum(["us-east", "eu-central", "ap-southeast", "on-prem"])
    .default("us-east"),
  adminName: z.string().min(2).max(120),
  adminEmail: z.string().email(),
  password: z.string().min(12, "Password must be at least 12 characters"),
  requireAdminMfa: z.boolean().default(true),
  setupToken: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const raw = await req.json();

    if (await assertNotAlreadyInitialized()) {
      return NextResponse.json(
        { error: "ExitSeal is already initialized", code: "ALREADY_INITIALIZED" },
        { status: 403 }
      );
    }

    if (raw?.action === "test_db") {
      const body = TestDbSchema.parse(raw);
      const tokenErr = checkSetupToken(body.setupToken);
      if (tokenErr) return tokenErr;
      await testDatabaseConnection(body.databaseUrl);
      return NextResponse.json({ ok: true, message: "PostgreSQL connection succeeded" });
    }

    if (raw?.action === "save_config") {
      const body = SaveConfigSchema.parse(raw);
      const tokenErr = checkSetupToken(body.setupToken);
      if (tokenErr) return tokenErr;

      await testDatabaseConnection(body.databaseUrl);

      const useRedis = body.queueMode === "bullmq" && Boolean(body.redisUrl?.trim());
      const existingKek =
        process.env.EXITSEAL_MASTER_KEK ?? process.env.OFFBOARD_MASTER_KEK;
      const existingHmac =
        process.env.EXITSEAL_AUDIT_HMAC_SECRET ??
        process.env.OFFBOARD_AUDIT_HMAC_SECRET;
      const existingSess =
        process.env.EXITSEAL_SESSION_SECRET ??
        process.env.OFFBOARD_SESSION_SECRET;

      const masterKek =
        existingKek && existingKek.length >= 32
          ? existingKek
          : crypto.randomBytes(32).toString("hex");
      const auditHmac =
        existingHmac && existingHmac.length >= 32
          ? existingHmac
          : crypto.randomBytes(32).toString("hex");
      const sessionSecret =
        existingSess && existingSess.length >= 32
          ? existingSess
          : crypto.randomBytes(32).toString("hex");

      const appUrl =
        body.appUrl?.trim() ||
        process.env.NEXT_PUBLIC_APP_URL ||
        `${req.nextUrl.protocol}//${req.nextUrl.host}`;

      writeWorkspaceEnvFile({
        DATABASE_URL: body.databaseUrl.trim(),
        PG_POOL_MAX: process.env.PG_POOL_MAX ?? "5",
        REDIS_URL: useRedis ? body.redisUrl!.trim() : "",
        EXITSEAL_QUEUE_MODE: useRedis ? "bullmq" : "inprocess",
        EXITSEAL_EMBEDDED_WORKER: useRedis ? "false" : "true",
        BULLMQ_PREFIX: process.env.BULLMQ_PREFIX ?? "exitseal",
        WORKER_SWEEP_INTERVAL_MS: process.env.WORKER_SWEEP_INTERVAL_MS ?? "60000",
        EXITSEAL_MASTER_KEK: masterKek,
        EXITSEAL_AUDIT_HMAC_SECRET: auditHmac,
        EXITSEAL_SESSION_SECRET: sessionSecret,
        EXITSEAL_DEPLOYMENT_MODE:
          process.env.EXITSEAL_DEPLOYMENT_MODE ?? "multi_tenant",
        EXITSEAL_ENABLE_SANDBOX_TARGETS: "false",
        NEXT_PUBLIC_APP_URL: appUrl,
        PORT: process.env.PORT ?? "3000",
        ALLOW_INSECURE_LOCAL_COOKIE: appUrl.startsWith("http://")
          ? "true"
          : "false",
      });

      await closeDb();
      await resetRuntimeDispatchers();
      migrationPromise = null;
      await ensureSchemaMigrated(true);

      if (!useRedis) {
        startEmbeddedSweeper(getQueueDispatcher());
      }

      const initialized = await isWorkspaceInitialized(getDb());
      return NextResponse.json({
        ok: true,
        needsSetup: !initialized,
        queueMode: useRedis ? "bullmq-redis" : "in-process",
      });
    }

    const body = CreateWorkspaceSchema.parse(raw);
    const tokenErr = checkSetupToken(body.setupToken);
    if (tokenErr) return tokenErr;

    if (!isRuntimeEnvConfigured()) {
      return NextResponse.json(
        { error: "Configure PostgreSQL database & security keys first", code: "ENV_NOT_CONFIGURED" },
        { status: 400 }
      );
    }

    const db = getDb();
    await ensureSchemaMigrated();

    const { tenant, owner } = await initializeWorkspace(
      db,
      {
        slug: body.slug,
        name: body.organizationName,
        dataRegion: body.dataRegion,
        adminEmail: body.adminEmail,
        adminName: body.adminName,
        adminPassword: body.password,
        requireAdminMfa: body.requireAdminMfa,
      },
      { requireEmptyDatabase: true }
    );

    return NextResponse.json(
      {
        ok: true,
        tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
        owner: { id: owner.id, email: owner.email },
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof Error && err.message === "WORKSPACE_ALREADY_INITIALIZED") {
      return NextResponse.json(
        { error: "ExitSeal is already initialized", code: "ALREADY_INITIALIZED" },
        { status: 403 }
      );
    }
    return jsonError(err);
  }
}
