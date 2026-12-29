import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

function loadDotEnv() {
  const envPath = path.resolve(".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function waitForPort(host: string, port: number, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const sock = net.createConnection({ host, port });
      sock.on("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.on("error", () => {
        sock.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timeout waiting for ${host}:${port}`));
        } else {
          setTimeout(check, 200);
        }
      });
    };
    check();
  });
}

function spawnTagged(
  tag: string,
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv
): ChildProcess {
  const child = spawn(cmd, args, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d: Buffer) => {
    process.stdout.write(`[${tag}] ${d.toString()}`);
  });
  child.stderr?.on("data", (d: Buffer) => {
    process.stderr.write(`[${tag}] ${d.toString()}`);
  });
  return child;
}

async function main() {
  loadDotEnv();
  const env = { ...process.env };
  const children: ChildProcess[] = [];

  const shutdown = () => {
    console.log("\n[dev-stack] Stopping all processes...");
    for (const c of children) {
      c.kill("SIGTERM");
    }
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const dbUrl = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5433/offboard";
  const parsedDb = new URL(dbUrl);
  const pgPort = Number(parsedDb.port || 5433);

  if (parsedDb.hostname === "127.0.0.1" && pgPort !== 5432) {
    console.log(`[dev-stack] Starting local PGlite PostgreSQL server on :${pgPort}...`);
    children.push(spawnTagged("pg", "npx", ["tsx", "packages/db/src/local-pg-server.ts"], env));
    await waitForPort("127.0.0.1", pgPort);
  }

  console.log("[dev-stack] Applying schema & running idempotent seed...");
  await new Promise<void>((resolve, reject) => {
    const seedProc = spawn("npx", ["tsx", "packages/db/src/seed.ts"], {
      env,
      stdio: "inherit",
    });
    seedProc.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`seed exited with ${code}`))
    );
  });

  if ((env.EXITSEAL_ENABLE_SANDBOX_TARGETS ?? env.OFFBOARD_ENABLE_SANDBOX_TARGETS) === "true") {
    console.log("[dev-stack] Starting Local Sandbox Connector Test Harness on :4010...");
    children.push(
      spawnTagged("sandbox", "npx", ["tsx", "packages/connectors/src/sandbox/server.ts"], env)
    );
  }

  console.log("[dev-stack] Starting BullMQ durable workflow worker...");
  children.push(spawnTagged("worker", "pnpm", ["--filter", "@exitseal/worker", "start"], env));

  console.log("[dev-stack] Starting Next.js Admin Console & REST API on :3000...");
  children.push(spawnTagged("web", "pnpm", ["--filter", "@exitseal/web", "dev"], env));
}

main().catch((err) => {
  console.error("[dev-stack] Fatal:", err);
  process.exit(1);
});
