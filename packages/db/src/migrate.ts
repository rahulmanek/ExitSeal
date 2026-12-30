import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getDb, type OffboardDb } from "./client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveMigrationsFolder(): string {
  const candidates = [
    path.resolve(__dirname, "../drizzle"),
    path.resolve(__dirname, "../../../packages/db/drizzle"),
    path.resolve(process.cwd(), "packages/db/drizzle"),
    path.resolve(process.cwd(), "../../packages/db/drizzle"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "meta/_journal.json"))) {
      return dir;
    }
  }
  throw new Error(
    `Could not locate ExitSeal Drizzle migrations folder (checked: ${candidates.join(", ")})`
  );
}

export async function runMigrations(db: OffboardDb = getDb()): Promise<void> {
  const migrationsFolder = resolveMigrationsFolder();
  await migrate(db, { migrationsFolder });
}
