"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, Lock, KeyRound, AlertTriangle, CheckCircle2 } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const showDevPresets =
    process.env.NODE_ENV !== "production" ||
    process.env.NEXT_PUBLIC_SHOW_DEV_PRESETS === "true";

  useEffect(() => {
    fetch("/api/setup")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.needsSetup) {
          router.replace("/setup");
        }
      })
      .catch(() => {});
  }, [router]);
  const [email, setEmail] = useState(
    showDevPresets ? "alex.mercer@acmecloud.io" : ""
  );
  const [password, setPassword] = useState(
    showDevPresets ? "ExitSealAdmin!2026" : ""
  );
  const [tenantSlug, setTenantSlug] = useState("");
  const [step, setStep] = useState<"password" | "mfa_challenge" | "mfa_enroll">("password");
  const [mfaCode, setMfaCode] = useState("");
  const [enrollData, setEnrollData] = useState<{
    secret: string;
    qrDataUrl: string;
  } | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          tenantSlug: tenantSlug.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Login failed");
      }

      if (data.requiresMfaChallenge) {
        setStep("mfa_challenge");
        return;
      }
      if (data.requiresMfaEnrollment) {
        const enrollRes = await fetch("/api/auth/mfa/enroll", { method: "POST" });
        const enrollJson = await enrollRes.json();
        if (!enrollRes.ok) throw new Error(enrollJson.error ?? "Failed to initialize MFA");
        setEnrollData({ secret: enrollJson.secret, qrDataUrl: enrollJson.qrDataUrl });
        setStep("mfa_enroll");
        return;
      }

      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleMfaVerify(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Invalid MFA code");
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "MFA verification failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleMfaEnrollConfirm(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/mfa/enroll", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Invalid TOTP code");
      setBackupCodes(data.backupCodes ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "MFA enrollment failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.12),transparent_55%)]">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0f1624] p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">ExitSeal</h1>
            <p className="text-xs text-slate-400">Zero-Trust Exit Automation Console</p>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {step === "password" && (
          <form onSubmit={handlePasswordLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                placeholder="admin@company.io"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Workspace Slug <span className="text-slate-500">(optional unless multi-org)</span>
              </label>
              <input
                type="text"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                placeholder="acme-cloud"
                className="w-full rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-sm text-slate-200 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold py-2.5 text-sm transition flex items-center justify-center gap-2"
            >
              <Lock className="w-4 h-4" />
              {loading ? "Authenticating..." : "Sign In to Console"}
            </button>

            {showDevPresets && (
              <div className="mt-5 rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 text-xs text-slate-400 space-y-1.5">
                <div className="font-semibold text-slate-300">Seeded Pilot Workspaces (Local Dev)</div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[
                    { label: "Owner (Acme)", email: "alex.mercer@acmecloud.io", pw: "ExitSealAdmin!2026" },
                    { label: "SecOps Admin 2", email: "priya.nair@acmecloud.io", pw: "ExitSealSecOps!2026" },
                    { label: "SOC2 Auditor", email: "elena.rostova@acmecloud.io", pw: "ExitSealAuditor!2026" },
                  ].map((preset) => (
                    <button
                      key={preset.email}
                      type="button"
                      onClick={() => {
                        setEmail(preset.email);
                        setPassword(preset.pw);
                      }}
                      className="rounded border border-slate-700 bg-slate-800/70 hover:bg-slate-800 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>
        )}

        {step === "mfa_challenge" && (
          <form onSubmit={handleMfaVerify} className="space-y-4">
            <div className="text-sm text-slate-300">
              Two-factor authentication is enabled. Enter your 6-digit authenticator code or a
              one-time backup recovery code.
            </div>
            <input
              type="text"
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder="123456 or ABCD-1234"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-center text-lg tracking-widest text-white focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 text-sm"
            >
              {loading ? "Verifying..." : "Verify MFA"}
            </button>
          </form>
        )}

        {step === "mfa_enroll" && !backupCodes && enrollData && (
          <form onSubmit={handleMfaEnrollConfirm} className="space-y-4">
            <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
              Tenant security policy requires Admin/Owner TOTP MFA enrollment before accessing
              resources.
            </div>
            <div className="flex flex-col items-center gap-2 rounded-xl bg-white p-3">
              <img src={enrollData.qrDataUrl} alt="TOTP QR Code" className="w-44 h-44" />
            </div>
            <div className="text-[11px] font-mono text-slate-400 break-all bg-slate-900 p-2 rounded border border-slate-800">
              Secret: {enrollData.secret}
            </div>
            <input
              type="text"
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder="Enter 6-digit code"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-center text-base tracking-widest text-white"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 text-sm flex items-center justify-center gap-2"
            >
              <KeyRound className="w-4 h-4" />
              {loading ? "Activating..." : "Confirm & Activate TOTP MFA"}
            </button>
          </form>
        )}

        {backupCodes && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
              <CheckCircle2 className="w-4 h-4" />
              TOTP MFA Enrolled Successfully
            </div>
            <p className="text-xs text-slate-400">
              Store these one-time recovery codes offline. Each code can be used once if you lose
              your authenticator device.
            </p>
            <div className="grid grid-cols-2 gap-2 font-mono text-xs bg-slate-900 p-3 rounded-lg border border-slate-800">
              {backupCodes.map((c) => (
                <div key={c} className="text-slate-200">
                  {c}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                router.push("/");
                router.refresh();
              }}
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 text-sm"
            >
              Enter ExitSeal Console
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
