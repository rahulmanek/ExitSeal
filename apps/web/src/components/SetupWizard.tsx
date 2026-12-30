"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Rocket,
  ShieldCheck,
} from "lucide-react";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function SetupWizard({
  requiresSetupToken,
}: {
  requiresSetupToken: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"loading" | "env" | "workspace">("loading");

  // Step 1: Database & Runtime Config
  const [useUriMode, setUseUriMode] = useState(true);
  const [databaseUrl, setDatabaseUrl] = useState("");
  const [pgHost, setPgHost] = useState("127.0.0.1");
  const [pgPort, setPgPort] = useState("5432");
  const [pgDatabase, setPgDatabase] = useState("exitseal");
  const [pgUser, setPgUser] = useState("exitseal");
  const [pgPassword, setPgPassword] = useState("");
  const [pgSsl, setPgSsl] = useState(false);
  const [queueMode, setQueueMode] = useState<"inprocess" | "bullmq">("inprocess");
  const [redisUrl, setRedisUrl] = useState("redis://127.0.0.1:6379");
  const [testOkMsg, setTestOkMsg] = useState<string | null>(null);

  // Step 2: Organization & Owner Account
  const [orgName, setOrgName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [region, setRegion] = useState<
    "us-east" | "eu-central" | "ap-southeast" | "on-prem"
  >("us-east");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [password, setPassword] = useState("");
  const [requireMfa, setRequireMfa] = useState(true);
  const [setupToken, setSetupToken] = useState("");

  const [health, setHealth] = useState<{
    dbReady: boolean;
    redisReady: boolean;
    queueMode: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/setup")
      .then((r) => r.json())
      .then((d) => {
        if (d.needsSetup === false) {
          router.replace("/login");
          return;
        }
        setHealth({
          dbReady: Boolean(d.dbReady),
          redisReady: Boolean(d.redisReady),
          queueMode: d.queueMode ?? "in-process",
        });
        setStep(d.needsEnvConfig || !d.dbReady ? "env" : "workspace");
      })
      .catch(() => {
        setStep("env");
      });
  }, [router]);

  function resolvedDatabaseUrl(): string {
    if (useUriMode) return databaseUrl.trim();
    const u = encodeURIComponent(pgUser.trim());
    const p = encodeURIComponent(pgPassword);
    const db = encodeURIComponent(pgDatabase.trim());
    const ssl = pgSsl ? "?sslmode=require" : "";
    return `postgres://${u}:${p}@${pgHost.trim()}:${pgPort.trim()}/${db}${ssl}`;
  }

  async function handleTestDb() {
    setLoading(true);
    setError(null);
    setTestOkMsg(null);
    try {
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test_db",
          databaseUrl: resolvedDatabaseUrl(),
          setupToken: setupToken || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Database connection failed");
      setTestOkMsg("PostgreSQL connection succeeded!");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Database connection failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setTestOkMsg(null);
    try {
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_config",
          databaseUrl: resolvedDatabaseUrl(),
          queueMode,
          redisUrl: queueMode === "bullmq" ? redisUrl : undefined,
          appUrl: window.location.origin,
          setupToken: setupToken || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to save configuration");
      if (data.needsSetup === false) {
        router.replace("/login");
        return;
      }
      setHealth({
        dbReady: true,
        redisReady: true,
        queueMode: data.queueMode ?? "in-process",
      });
      setStep("workspace");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Configuration save failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_workspace",
          organizationName: orgName,
          slug: slug || slugify(orgName),
          dataRegion: region,
          adminName,
          adminEmail,
          password,
          requireAdminMfa: requireMfa,
          setupToken: setupToken || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Setup failed");
      router.push("/login");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to initialize workspace"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.12),transparent_55%)]">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#0f1624] p-8 shadow-2xl">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                ExitSeal Installer
              </h1>
              <p className="text-xs text-slate-400">
                {step === "env"
                  ? "Step 1 of 2 — Connect PostgreSQL & Auto-Generate Keys"
                  : step === "workspace"
                    ? "Step 2 of 2 — Create Organization & Owner Account"
                    : "Checking system readiness..."}
              </p>
            </div>
          </div>

          {health && step !== "loading" && (
            <div className="flex items-center gap-2 text-[11px]">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 border ${
                  health.dbReady
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                }`}
              >
                <Database className="w-3 h-3" />
                PG
              </span>
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
                <CheckCircle2 className="w-3 h-3" />
                {health.queueMode === "in-process" ? "1-Process" : "Redis"}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {testOkMsg && (
          <div className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{testOkMsg}</span>
          </div>
        )}

        {step === "env" && (
          <form onSubmit={handleSaveConfig} className="space-y-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">
                PostgreSQL Connection
              </span>
              <button
                type="button"
                onClick={() => setUseUriMode(!useUriMode)}
                className="text-emerald-400 hover:underline"
              >
                {useUriMode ? "Use individual fields" : "Paste connection URI"}
              </button>
            </div>

            {useUriMode ? (
              <input
                type="text"
                required
                value={databaseUrl}
                onChange={(e) => setDatabaseUrl(e.target.value)}
                placeholder="postgres://user:password@host:5432/exitseal"
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    required
                    value={pgHost}
                    onChange={(e) => setPgHost(e.target.value)}
                    placeholder="Host"
                    className="col-span-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={pgPort}
                    onChange={(e) => setPgPort(e.target.value)}
                    placeholder="5432"
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={pgDatabase}
                    onChange={(e) => setPgDatabase(e.target.value)}
                    placeholder="Database name"
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={pgUser}
                    onChange={(e) => setPgUser(e.target.value)}
                    placeholder="Username"
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <input
                  type="password"
                  value={pgPassword}
                  onChange={(e) => setPgPassword(e.target.value)}
                  placeholder="Database password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pgSsl}
                    onChange={(e) => setPgSsl(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900 text-emerald-500"
                  />
                  Require SSL (`sslmode=require`, needed for Neon/Supabase)
                </label>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Runtime Queue Mode
              </label>
              <select
                value={queueMode}
                onChange={(e) =>
                  setQueueMode(e.target.value as "inprocess" | "bullmq")
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              >
                <option value="inprocess">
                  1-Process Mode (CloudPanel / Shared Hosting — No Redis needed)
                </option>
                <option value="bullmq">
                  Distributed BullMQ + Redis (VPS / Multi-Process)
                </option>
              </select>
            </div>

            {queueMode === "bullmq" && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Redis URL
                </label>
                <input
                  type="text"
                  required
                  value={redisUrl}
                  onChange={(e) => setRedisUrl(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {requiresSetupToken && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Setup Token
                </label>
                <input
                  type="password"
                  required
                  value={setupToken}
                  onChange={(e) => setSetupToken(e.target.value)}
                  placeholder="Matches EXITSEAL_SETUP_TOKEN"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-[11px] text-slate-400 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                256-bit encryption keys (KEK, Audit HMAC &amp; Session secret) will be
                auto-generated and saved securely to <code className="text-slate-200">.env</code>.
              </span>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={loading}
                onClick={handleTestDb}
                className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 px-4 py-2.5 text-xs font-medium text-slate-200 transition"
              >
                Test Connection
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold py-2.5 text-sm transition flex items-center justify-center gap-2"
              >
                <Database className="w-4 h-4" />
                {loading ? "Saving & Migrating..." : "Save Config & Continue"}
              </button>
            </div>
          </form>
        )}

        {step === "workspace" && (
          <form onSubmit={handleCreateWorkspace} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={orgName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOrgName(val);
                    if (!slugEdited) setSlug(slugify(val));
                  }}
                  placeholder="Acme Cloud Inc."
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Workspace Slug
                </label>
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => {
                    setSlugEdited(true);
                    setSlug(
                      e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "")
                    );
                  }}
                  placeholder="acme-cloud"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Owner Full Name
                </label>
                <input
                  type="text"
                  required
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="Alex Mercer"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Data Region
                </label>
                <select
                  value={region}
                  onChange={(e) =>
                    setRegion(
                      e.target.value as
                        | "us-east"
                        | "eu-central"
                        | "ap-southeast"
                        | "on-prem"
                    )
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="us-east">us-east</option>
                  <option value="eu-central">eu-central</option>
                  <option value="ap-southeast">ap-southeast</option>
                  <option value="on-prem">on-prem</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Owner Work Email
              </label>
              <input
                type="email"
                required
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="security@acmecloud.io"
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Owner Password{" "}
                <span className="text-slate-500">(min 12 chars)</span>
              </label>
              <input
                type="password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Choose a strong password"
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {requiresSetupToken && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Setup Token
                </label>
                <input
                  type="password"
                  required
                  value={setupToken}
                  onChange={(e) => setSetupToken(e.target.value)}
                  placeholder="Matches EXITSEAL_SETUP_TOKEN"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={requireMfa}
                onChange={(e) => setRequireMfa(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-emerald-500"
              />
              Enforce TOTP Two-Factor Authentication for admins (Recommended)
            </label>

            <button
              type="submit"
              disabled={loading || health?.dbReady === false}
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold py-2.5 text-sm transition flex items-center justify-center gap-2"
            >
              <Rocket className="w-4 h-4" />
              {loading
                ? "Initializing ExitSeal..."
                : "Complete Setup & Create Workspace"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
