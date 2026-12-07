"use client";

import { FormEvent, useState } from "react";

export default function ChangePasswordForm({ forced = false }: { forced?: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const inputCls =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    if (next !== confirm) {
      setStatus({ ok: false, msg: "New password and confirmation don't match." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus({ ok: true, msg: "Password updated." });
        setCurrent("");
        setNext("");
        setConfirm("");
        // A forced change was blocking every other page. A full load (not a client navigation) drops the router's cached
        // redirects back to this page and picks up the fresh session cookie.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load is the point here (see above)
        if (forced) window.location.assign("/performance");
      } else {
        setStatus({ ok: false, msg: data.message ?? "Failed to change password." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-white rounded-xl shadow-sm p-6 max-w-md">
      <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-4">
        Change password
      </h2>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="current-password" className="block text-sm font-medium text-slate-700 mb-1">
            Current password
          </label>
          <input
            id="current-password"
            type="password"
            required
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="new-password" className="block text-sm font-medium text-slate-700 mb-1">
            New password <span className="font-normal text-slate-400">(min 8 characters)</span>
          </label>
          <input
            id="new-password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="confirm-password" className="block text-sm font-medium text-slate-700 mb-1">
            Confirm new password
          </label>
          <input
            id="confirm-password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={inputCls}
          />
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? "Updating…" : "Update password"}
          </button>
          {status && (
            <span className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>
              {status.msg}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
