import { closeDb, getDb, loadWorkspaceEnv } from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { recoverStuckLeasesAndTimers, startBullMqWorker } from "@exitseal/workflow";

loadWorkspaceEnv();

async function main() {
  const db = getDb();
  await runMigrations(db);

  const runtime = startBullMqWorker({
    workerId: `exitseal-worker-${process.pid}`,
    concurrency: 8,
  });

  const recovered = await recoverStuckLeasesAndTimers(db, runtime.dispatcher);
  console.log(
    `[worker] ExitSeal durable worker running (scheduled=${recovered.scheduledDispatched}, leasesRecovered=${recovered.leasesRecovered})`
  );

  const shutdown = async () => {
    console.log("[worker] Shutting down...");
    await runtime.stop();
    await closeDb();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[worker] Fatal startup error:", err);
  process.exit(1);
});
