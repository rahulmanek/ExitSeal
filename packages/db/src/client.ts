import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import pg from "pg";
import { loadWorkspaceEnv } from "./env-loader";
import * as schema from "./schema";

loadWorkspaceEnv();

const { Pool } = pg;

export type OffboardDb = NodePgDatabase<typeof schema>;

let globalPool: pg.Pool | null = null;
let globalDb: OffboardDb | null = null;

export function getDatabaseUrl(): string {
  return (
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@127.0.0.1:5433/offboard"
  );
}

export function getPool(): pg.Pool {
  if (!globalPool) {
    globalPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: Number(process.env.PG_POOL_MAX ?? 5),
      idleTimeoutMillis: 15_000,
    });
  }
  return globalPool;
}

export function getDb(): OffboardDb {
  if (!globalDb) {
    globalDb = drizzle(getPool(), { schema });
  }
  return globalDb;
}

export async function closeDb(): Promise<void> {
  if (globalPool) {
    await globalPool.end();
    globalPool = null;
    globalDb = null;
  }
}

export async function testDatabaseConnection(databaseUrl: string): Promise<void> {
  const client = new pg.Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 8_000,
  });
  await client.connect();
  try {
    await client.query("SELECT 1");
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Executes database operations inside an explicit PostgreSQL transaction
 * tagged with `app.current_tenant_id` for defense-in-depth multi-tenant isolation.
 */
export async function withTenantTransaction<T>(
  tenantId: string,
  fn: (tx: OffboardDb) => Promise<T>,
  db: OffboardDb = getDb()
): Promise<T> {
  return db.transaction(async (tx) => {
    const safeTenant = tenantId.replace(/[^a-zA-Z0-9-]/g, "");
    await tx.execute(
      sql.raw(`SET LOCAL app.current_tenant_id = '${safeTenant}'`)
    );
    return fn(tx as unknown as OffboardDb);
  });
}
