import { loadWorkspaceEnv } from "./env-loader";
import { closeDb, getDb } from "./client";
import { runMigrations } from "./migrate";

loadWorkspaceEnv();

async function main() {
  const db = getDb();
  await runMigrations(db);
  console.log("[migrate] Database schema migrations applied cleanly.");
}

main()
  .then(() => closeDb())
  .catch(async (err) => {
    console.error("[migrate] Migration failed:", err);
    await closeDb().catch(() => {});
    process.exit(1);
  });
