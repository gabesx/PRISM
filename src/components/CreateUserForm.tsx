"use client";

import { useState } from "react";

export type CreatedUser = {
  id: number;
  name: string;
  email: string;
  role: string;
  roleLabel: string;
  baseRole: string;
  isActive: boolean;
  hasPerformanceAccess: boolean;
};

const EMPTY_CREATE = { name: "", email: "", role: "manager", password: "", grantPerformanceAccess: false };

const inputCls =
  "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";

export default function CreateUserForm({
  roleOptions,
  onCreated,
  onCancel,
}: {
  roleOptions: { key: string; label: string; baseRole: string }[];
  onCreated: (user: CreatedUser) => void;
  onCancel?: () => void;
}) {
  const [create, setCreate] = useState({ ...EMPTY_CREATE });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  async function handleCreate() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(create),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatus({ ok: false, msg: data.message ?? "Request failed." });
        return;
      }
      setCreate({ ...EMPTY_CREATE });
      setStatus({ ok: true, msg: `User ${data.user.email} created.` });
      onCreated(data.user as CreatedUser);
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-white rounded-xl shadow-sm p-6 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">Add user</h2>
        {onCancel && (
          <button onClick={onCancel} className="text-sm text-slate-500 hover:underline">
            Cancel
          </button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <input
          placeholder="Name *"
          value={create.name}
          onChange={(e) => setCreate({ ...create, name: e.target.value })}
          className={inputCls}
        />
        <input
          placeholder="Email *"
          type="email"
          value={create.email}
          onChange={(e) => setCreate({ ...create, email: e.target.value })}
          className={inputCls}
        />
        <select
          value={create.role}
          onChange={(e) => setCreate({ ...create, role: e.target.value })}
          className={inputCls}
        >
          {roleOptions.map((o) => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>
        <input
          placeholder="Password * (min 8)"
          type="password"
          autoComplete="new-password"
          value={create.password}
          onChange={(e) => setCreate({ ...create, password: e.target.value })}
          className={inputCls}
        />
      </div>
      {(roleOptions.find((o) => o.key === create.role)?.baseRole ?? create.role) === "user" && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={create.grantPerformanceAccess}
            onChange={(e) => setCreate({ ...create, grantPerformanceAccess: e.target.checked })}
            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
          />
          Grant performance-dashboard access (a role based on <code>user</code> has none by default)
        </label>
      )}
      <div className="flex items-center gap-4">
        <button
          onClick={handleCreate}
          disabled={busy || !create.name.trim() || !create.email.trim() || create.password.length < 8}
          className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Create user
        </button>
        {status && (
          <span className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>{status.msg}</span>
        )}
      </div>
    </section>
  );
}
