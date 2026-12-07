"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export type ConnectedAccountsProps = {
  /** Google can be used to connect right now (switched on, or verified and the viewer is an administrator). */
  googleAvailable: boolean;
  /** The Google address recorded when the account was connected, or null. */
  linkedEmail: string | null;
  hasPassword: boolean;
  /** The session has confirmed it is the user within the last five minutes (a hint; the server checks every action). */
  recentlyConfirmed: boolean;
  /** Result of the round trip that just ended (?google_link / ?google_reauth), from the URL. */
  flash: { kind: "link" | "reauth"; ok: boolean; reason: string | null } | null;
};

const REASONS: Record<string, string> = {
  identity_conflict:
    "That Google account is already connected to another user.",
  different_account: "That is not the Google account connected here.",
  session_mismatch: "Your session changed during sign-in. Please try again.",
  not_allowed: "Google sign-in is not available right now.",
  domain_not_allowed:
    "That Google account is outside the organisation's allowed domains.",
  hosted_domain_missing:
    "That Google account does not belong to the organisation's Google Workspace.",
};

const inputCls =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const primary =
  "rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const ghost =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";

type Step =
  | "idle"
  | "confirm-password-connect"
  | "confirm-password-disconnect"
  | "set-password";

/**
 * My account → Connected accounts. Connecting or disconnecting Google first asks you to confirm it is you (your password;
 * for an account with no password, Google again), because these change how your account can be entered. The server enforces that
 * confirmation on every action: nothing here is trusted.
 */
export default function ConnectedAccounts({
  googleAvailable,
  linkedEmail,
  hasPassword,
  recentlyConfirmed,
  flash,
}: ConnectedAccountsProps) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(
    flash?.kind === "reauth" && flash.ok && !hasPassword && linkedEmail
      ? "set-password"
      : "idle",
  );
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(
    flash
      ? {
          ok: flash.ok,
          msg: flash.ok
            ? flash.kind === "link"
              ? "Google account connected."
              : "Confirmed with Google."
            : (flash.reason && REASONS[flash.reason]) ||
              "That did not work. Please try again.",
        }
      : null,
  );

  async function post(
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      ok: res.ok,
      status: res.status,
      data: await res.json().catch(() => ({})),
    };
  }

  const fail = (data: Record<string, unknown>, fallback: string) =>
    setStatus({
      ok: false,
      msg: typeof data.message === "string" ? data.message : fallback,
    });

  async function toGoogle(intent: "link" | "reauth") {
    const r = await post("/api/auth/google/start", {
      intent,
      next: "/settings/account",
    });
    if (r.ok && typeof r.data.url === "string") {
      window.location.assign(r.data.url);
      return;
    }
    if (r.data.reauth_required) setStep("confirm-password-connect");
    else fail(r.data, "Could not start Google sign-in.");
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setStatus(null);
    try {
      await action();
    } catch {
      setStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const connect = () =>
    run(async () =>
      hasPassword && !recentlyConfirmed
        ? setStep("confirm-password-connect")
        : toGoogle("link"),
    );
  const disconnect = () =>
    run(async () =>
      !recentlyConfirmed
        ? setStep("confirm-password-disconnect")
        : doDisconnect(),
    );

  async function doDisconnect() {
    const r = await post("/api/auth/identities/unlink");
    if (r.ok) {
      setStatus({ ok: true, msg: "Google account disconnected." });
      setStep("idle");
      router.refresh();
    } else if (r.data.reauth_required) setStep("confirm-password-disconnect");
    else fail(r.data, "Could not disconnect.");
  }

  function confirmWithPassword(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const r = await post("/api/auth/reauth", { password });
      if (!r.ok) return fail(r.data, "Password is incorrect.");
      setPassword("");
      if (step === "confirm-password-connect") await toGoogle("link");
      else await doDisconnect();
    });
  }

  function savePassword(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const r = await post("/api/auth/set-password", { newPassword });
      if (!r.ok) {
        if (r.data.reauth_required) setStep("idle");
        return fail(r.data, "Could not set the password.");
      }
      setNewPassword("");
      setStep("idle");
      setStatus({
        ok: true,
        msg: "Password set. You can now also sign in with your email and password.",
      });
      router.refresh();
    });
  }

  return (
    <section
      className="bg-white rounded-xl shadow-sm p-6 max-w-md"
      aria-labelledby="connected-accounts"
    >
      <h2
        id="connected-accounts"
        className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-1"
      >
        Connected accounts
      </h2>
      <p className="text-sm text-slate-500 mb-4">
        Sign in with Google instead of typing your password.
      </p>

      <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">Google</p>
          <p className="text-xs text-slate-500 truncate">
            {linkedEmail
              ? `Connected as ${linkedEmail}`
              : googleAvailable
                ? "Not connected"
                : "Not available"}
          </p>
        </div>
        {linkedEmail ? (
          <button
            type="button"
            className={ghost}
            disabled={busy || step !== "idle"}
            onClick={() => void disconnect()}
          >
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            className={ghost}
            disabled={busy || !googleAvailable || step !== "idle"}
            onClick={() => void connect()}
          >
            Connect
          </button>
        )}
      </div>

      {(step === "confirm-password-connect" ||
        step === "confirm-password-disconnect") && (
        <form onSubmit={confirmWithPassword} className="mt-4 space-y-3">
          <label
            htmlFor="confirm-account-password"
            className="block text-sm font-medium text-slate-700"
          >
            Confirm it is you: enter your password
          </label>
          <input
            id="confirm-account-password"
            type="password"
            required
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputCls}
          />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primary}>
              {busy ? "Checking…" : "Confirm"}
            </button>
            <button
              type="button"
              className={ghost}
              disabled={busy}
              onClick={() => setStep("idle")}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {linkedEmail && !hasPassword && step === "idle" && (
        <div className="mt-4 rounded-lg bg-slate-50 px-3 py-3">
          <p className="text-sm text-slate-700">
            This account has no password: Google is the only way in. Set one so
            you can still sign in if Google is unavailable.
          </p>
          <button
            type="button"
            className={`${ghost} mt-3`}
            disabled={busy}
            onClick={() => void run(() => toGoogle("reauth"))}
          >
            Set a password…
          </button>
        </div>
      )}

      {step === "set-password" && (
        <form onSubmit={savePassword} className="mt-4 space-y-3">
          <label
            htmlFor="first-password"
            className="block text-sm font-medium text-slate-700"
          >
            New password (at least 8 characters)
          </label>
          <input
            id="first-password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            autoFocus
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={inputCls}
          />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primary}>
              {busy ? "Saving…" : "Set password"}
            </button>
            <button
              type="button"
              className={ghost}
              disabled={busy}
              onClick={() => setStep("idle")}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div aria-live="polite" role="status" className="empty:hidden mt-3">
        {status && (
          <p
            className={`rounded-lg border px-3 py-2 text-sm ${status.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"}`}
          >
            {status.msg}
          </p>
        )}
      </div>
    </section>
  );
}
