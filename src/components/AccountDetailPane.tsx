"use client";

import { useState } from "react";
import type { ManagedAccount } from "./UserAccessWorkspace";
import AccountVisibilityForm from "./AccountVisibilityForm";
import Toggle from "./Toggle";

const ROLE_BADGE: Record<string, string> = {
  admin: "bg-purple-50 text-purple-700 border-purple-200",
  supervisor: "bg-blue-50 text-blue-700 border-blue-200",
  manager: "bg-emerald-50 text-emerald-700 border-emerald-200",
  user: "bg-slate-50 text-slate-600 border-slate-200",
};

const inputCls =
  "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";

type SubTab = "Account" | "Visibility";

type Draft = {
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  grantPerformanceAccess: boolean;
  newPassword: string;
};

function toDraft(a: ManagedAccount): Draft {
  return {
    name: a.name,
    email: a.email,
    role: a.role,
    isActive: a.isActive,
    grantPerformanceAccess: a.hasPerformanceAccess && a.baseRole === "user",
    newPassword: "",
  };
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function accessHint(a: ManagedAccount): string {
  if (a.baseRole !== "user") return "Dashboard access granted by role";
  if (a.hasPerformanceAccess) return "Dashboard access granted explicitly";
  return "No dashboard access — a role based on user needs an explicit grant";
}

export default function AccountDetailPane({
  account,
  roleOptions,
  currentUserId,
  divisions,
  tribes,
  jiraUsers,
  jiraConfigured,
  onSaved,
}: {
  account: ManagedAccount;
  roleOptions: { key: string; label: string; baseRole: string }[];
  currentUserId: number;
  divisions: string[];
  tribes: string[];
  jiraUsers: { id: number; name: string; squad: string | null; jiraAccountId: string | null }[];
  jiraConfigured: boolean;
  onSaved: (updated: Omit<ManagedAccount, "rolesScope" | "tribesScope" | "jiraUserIdsScope" | "roster" | "google">) => void;
}) {
  const [tab, setTab] = useState<SubTab>("Account");
  const [draft, setDraft] = useState<Draft>(() => toDraft(account));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [resettingPassword, setResettingPassword] = useState(false);
  const isSelf = account.id === currentUserId;
  const draftBase = roleOptions.find((o) => o.key === draft.role)?.baseRole ?? draft.role;

  // Reset the form when a different account is selected — done during render
  // (not an effect) so it doesn't cost an extra render pass.
  const [renderedId, setRenderedId] = useState(account.id);
  if (renderedId !== account.id) {
    setRenderedId(account.id);
    setDraft(toDraft(account));
    setStatus(null);
    setTab("Account");
    setResettingPassword(false);
  }

  async function handleSave() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: account.id,
          name: draft.name,
          email: draft.email,
          role: draft.role,
          isActive: draft.isActive,
          grantPerformanceAccess: draft.grantPerformanceAccess,
          ...(draft.newPassword ? { newPassword: draft.newPassword } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatus({ ok: false, msg: data.message ?? "Request failed." });
        return;
      }
      onSaved(data.user);
      setDraft((d) => ({ ...d, newPassword: "" }));
      setResettingPassword(false);
      setStatus({ ok: true, msg: draft.newPassword ? "Saved — password reset." : "Saved." });
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-white rounded-xl shadow-sm">
      <div className="flex items-center justify-between px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-semibold text-slate-600">
            {initials(account.name)}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-900">{account.name}</span>
              {isSelf && <span className="text-xs uppercase text-slate-400">(you)</span>}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">{accessHint(account)}</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {account.google ? `Google sign-in linked${account.google.lastLoginAt ? `, last used ${account.google.lastLoginAt.slice(0, 10)}` : ", not used yet"}.` : "Google sign-in not linked yet (password only)."}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {account.roster ? (
                <>
                  On the Team Roster: {[account.roster.division, account.roster.tribe, account.roster.squad].filter(Boolean).join(" · ")}{" "}
                  <a href={`/settings/squad?member=${account.roster.memberId}`} className="text-emerald-700 hover:underline">
                    View on Team Roster →
                  </a>
                </>
              ) : (
                <>
                  Not matched to a Team Roster person (matched by email).{" "}
                  <a href="/settings/squad" className="text-emerald-700 hover:underline">
                    Open Team Roster →
                  </a>
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full border px-2 py-0.5 text-xs uppercase ${ROLE_BADGE[account.role] ?? ROLE_BADGE.user}`}>
            {account.role}
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-xs ${account.isActive ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-600"}`}>
            {account.isActive ? "active" : "deactivated"}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1 border-t border-b border-slate-100 px-6" role="tablist">
        {(["Account", "Visibility"] as SubTab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors mt-1 mb-1 ${
              tab === t ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="px-6 py-5">
        {tab === "Account" ? (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Account settings</h3>
              <p className="text-sm text-slate-500 mt-0.5">
                Update this person&apos;s role, sign-in, and account status.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Name</label>
                <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
                <input value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} className={inputCls} />
              </div>
            </div>

            {/* Role */}
            <div className="rounded-lg border border-slate-200 p-4 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Role</p>
                  <p className="text-sm text-slate-500 mt-0.5">Controls dashboard access and account permissions.</p>
                </div>
                <select
                  value={draft.role}
                  disabled={isSelf}
                  title={isSelf ? "You can't change your own role" : undefined}
                  onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                  className={inputCls + " max-w-[10rem] shrink-0 disabled:bg-slate-100 disabled:text-slate-400"}
                >
                  {roleOptions.map((o) => (
                    <option key={o.key} value={o.key}>{o.label}</option>
                  ))}
                </select>
              </div>
              <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                Roles based on admin, supervisor, or manager receive dashboard access automatically. A custom role inherits its base role&apos;s access; which pages it opens is set in Roles &amp; Access.
              </div>
            </div>

            {/* Dashboard access */}
            <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div>
                <p className="text-sm font-semibold text-slate-900">Dashboard access</p>
                {draftBase === "user" ? (
                  <p className="text-sm text-slate-500 mt-0.5">
                    Required for a role based on User. This controls dashboard entry, not which
                    performance rows they can see.
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-slate-500 mt-0.5">
                      Granted automatically through the {draftBase} base role.
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      To change this, choose a role based on User above and set an explicit grant.
                    </p>
                  </>
                )}
              </div>
              <Toggle
                checked={draftBase === "user" ? draft.grantPerformanceAccess : true}
                disabled={draftBase !== "user"}
                title={draftBase !== "user" ? "Granted automatically for this role" : undefined}
                onChange={(v) => setDraft({ ...draft, grantPerformanceAccess: v })}
              />
            </div>

            {/* Password */}
            <div className="rounded-lg border border-slate-200 p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Password</p>
                  <p className="text-sm text-slate-500 mt-0.5">For security, passwords are never displayed here.</p>
                </div>
                {!resettingPassword && (
                  <button
                    onClick={() => setResettingPassword(true)}
                    className="shrink-0 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Reset password
                  </button>
                )}
              </div>
              {resettingPassword && (
                <div className="mt-3 flex items-center gap-3">
                  <input
                    placeholder="New password (min 8)"
                    type="password"
                    autoComplete="new-password"
                    value={draft.newPassword}
                    onChange={(e) => setDraft({ ...draft, newPassword: e.target.value })}
                    className={inputCls + " max-w-xs"}
                  />
                  <button
                    onClick={() => {
                      setResettingPassword(false);
                      setDraft((d) => ({ ...d, newPassword: "" }));
                    }}
                    className="text-sm text-slate-500 hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            <hr className="border-slate-100" />

            {/* Account status */}
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-slate-900">Account status</p>
                <p className="text-sm text-slate-500 mt-0.5">Active accounts can sign in to Performance.</p>
                <p className="text-xs text-slate-400 mt-1">Changes apply to the selected account only.</p>
              </div>
              <div className="flex items-center gap-2">
                <Toggle
                  checked={draft.isActive}
                  disabled={isSelf}
                  title={isSelf ? "You can't deactivate yourself" : undefined}
                  onChange={(v) => setDraft({ ...draft, isActive: v })}
                />
                <span className="text-sm text-slate-700">{draft.isActive ? "Active" : "Deactivated"}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-4">
              {status && (
                <span className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>{status.msg}</span>
              )}
              <button
                onClick={handleSave}
                disabled={busy}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </div>
        ) : (
          <AccountVisibilityForm
            account={account}
            divisions={divisions}
            tribes={tribes}
            jiraUsers={jiraUsers}
            jiraConfigured={jiraConfigured}
          />
        )}
      </div>
    </section>
  );
}
