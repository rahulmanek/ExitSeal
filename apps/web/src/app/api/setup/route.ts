import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  getDb,
  initializeWorkspace,
  isWorkspaceInitialized,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { getRedis, isRedisConfigured, jsonError } from "@/lib/server-context";

let migrationPromise: Promise<void> | null = null;

async function ensureSchemaMigrated() {
  if (!migrationPromise) {
    migrationPromise = runMigrations(getDb()).catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  await migrationPromise;
}

export async function GET() {
  try {
    const db = getDb();
    await ensureSchemaMigrated();
    const initialized = await isWorkspaceInitialized(db);

    const redisEnabled = isRedisConfigured();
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
      needsSetup: !initialized,
      dbReady: true,
      redisReady,
      queueMode: redisEnabled ? "bullmq-redis" : "in-process",
      requiresSetupToken: Boolean(process.env.EXITSEAL_SETUP_TOKEN),
    });
  } catch (err) {
    return NextResponse.json(
      {
        needsSetup: true,
        dbReady: false,
        redisReady: false,
        error: err instanceof Error ? err.message : "Database not reachable",
      },
      { status: 503 }
    );
  }
}

const SetupSchema = z.object({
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
    const expectedToken = process.env.EXITSEAL_SETUP_TOKEN;
    const body = SetupSchema.parse(await req.json());

    if (expectedToken && body.setupToken !== expectedToken) {
      return NextResponse.json(
        { error: "Invalid setup token", code: "INVALID_SETUP_TOKEN" },
        { status: 403 }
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
