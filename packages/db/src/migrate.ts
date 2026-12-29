import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getDb, type OffboardDb } from "./client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(db: OffboardDb = getDb()): Promise<void> {
  const migrationsFolder = path.resolve(__dirname, "../drizzle");
  await migrate(db, { migrationsFolder });
}
