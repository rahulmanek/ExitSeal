"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Database, Rocket, ShieldCheck } from "lucide-react";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function SetupWizard({ requiresSetupToken }: { requiresSetupToken: boolean }) {
  const router = useRouter();
  const [orgName, setOrgName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [region, setRegion] = useState<"us-east" | "eu-central" | "ap-southeast" | "on-prem">("us-east");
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
      })
      .catch(() => {
        setHealth({ dbReady: false, redisReady: false, queueMode: "in-process" });
      });
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
      setError(err instanceof Error ? err.message : "Failed to initialize workspace");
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
              <h1 className="text-xl font-bold tracking-tight text-white">ExitSeal Setup</h1>
              <p className="text-xs text-slate-400">First-run workspace & owner installer</p>
            </div>
          </div>

          {health && (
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
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 border ${
                  health.redisReady
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                }`}
              >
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

        <form onSubmit={handleSubmit} className="space-y-4">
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
                  setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""));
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
                  setRegion(e.target.value as "us-east" | "eu-central" | "ap-southeast" | "on-prem")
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
              Owner Password <span className="text-slate-500">(min 12 chars)</span>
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
            {loading ? "Initializing ExitSeal..." : "Complete Setup & Create Workspace"}
          </button>
        </form>
      </div>
    </main>
  );
}
