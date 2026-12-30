import fs from "node:fs";
import path from "node:path";

function findEnvFilePaths(): string[] {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), "../../../../.env"),
  ];
  const explicitRoot = process.env.EXITSEAL_ROOT_DIR?.trim();
  if (explicitRoot) {
    candidates.unshift(path.resolve(explicitRoot, ".env"));
  }
  return candidates;
}

export function resolveWorkspaceRoot(): string {
  const explicit = process.env.EXITSEAL_ROOT_DIR?.trim();
  if (explicit) return explicit;

  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(dir, "package.json");
    const drizzleDir = path.join(dir, "packages/db/drizzle");
    if (
      fs.existsSync(/*turbopackIgnore: true*/ pkgPath) &&
      fs.existsSync(/*turbopackIgnore: true*/ drizzleDir)
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/**
 * Loads key=value pairs from `.env` if not already defined in `process.env`.
 */
export function loadWorkspaceEnv(options?: { overrideEmpty?: boolean }): void {
  for (const envPath of findEnvFilePaths()) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ envPath)) continue;
    const lines = fs
      .readFileSync(/*turbopackIgnore: true*/ envPath, "utf8")
      .split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env) || (options?.overrideEmpty && !process.env[key])) {
        process.env[key] = val;
      }
    }
    break;
  }
}

export function isRuntimeEnvConfigured(): boolean {
  loadWorkspaceEnv({ overrideEmpty: true });
  const dbUrl = process.env.DATABASE_URL?.trim();
  const kek = (
    process.env.EXITSEAL_MASTER_KEK ?? process.env.OFFBOARD_MASTER_KEK
  )?.trim();
  const hmac = (
    process.env.EXITSEAL_AUDIT_HMAC_SECRET ??
    process.env.OFFBOARD_AUDIT_HMAC_SECRET
  )?.trim();
  return Boolean(dbUrl && kek && kek.length >= 32 && hmac && hmac.length >= 32);
}

/**
 * Writes clean `.env` configuration at the workspace root and applies it to `process.env`.
 */
export function writeWorkspaceEnvFile(vars: Record<string, string>): string {
  const root = resolveWorkspaceRoot();
  const envPath = path.join(root, ".env");

  const lines = [
    "# Configured via ExitSeal Setup",
    ...Object.entries(vars).map(([k, v]) => `${k}=${v}`),
    "",
  ];

  fs.writeFileSync(/*turbopackIgnore: true*/ envPath, lines.join("\n"), {
    mode: 0o600,
  });

  for (const [k, v] of Object.entries(vars)) {
    process.env[k] = v;
  }
  return envPath;
}
