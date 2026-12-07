"use client";

import { useMemo, useState } from "react";
import Toggle from "./Toggle";

export type AppUser = {
  id: number;
  name: string;
  email: string;
  role: string;
  roleLabel: string;
  baseRole: string;
  isActive: boolean;
  hasPerformanceAccess: boolean;
  google?: { linkedAt: string; lastLoginAt: string | null } | null;
  roster?: { memberId: number; division: string; tribe: string | null; squad: string | null } | null;
};

const ROLE_BADGE: Record<string, string> = {
  admin: "bg-purple-50 text-purple-700 border-purple-200",
  supervisor: "bg-blue-50 text-blue-700 border-blue-200",
  manager: "bg-emerald-50 text-emerald-700 border-emerald-200",
  user: "bg-slate-50 text-slate-600 border-slate-200",
};

type RoleFilter = string;
type StatusFilter = "all" | "active" | "deactivated";
type SortField = "name" | "email" | "role" | "status";

const SORT_FIELDS: { value: SortField; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "email", label: "Email" },
  { value: "role", label: "Role" },
  { value: "status", label: "Status" },
];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export default function AccountsTable({
  currentUserId,
  users,
  roleOptions,
  onEdit,
  onUpdated,
  onAddNew,
}: {
  currentUserId: number;
  users: AppUser[];
  roleOptions: { key: string; label: string; baseRole: string }[];
  onEdit: (id: number) => void;
  onUpdated: (user: AppUser) => void;
  onAddNew: () => void;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});

  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortAsc, setSortAsc] = useState(true);

  const counts = useMemo(
    () => ({
      all: users.length,
      active: users.filter((u) => u.isActive).length,
      deactivated: users.filter((u) => !u.isActive).length,
    }),
    [users]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = users
      .filter((u) => (roleFilter === "all" ? true : u.role === roleFilter))
      .filter((u) => (statusFilter === "all" ? true : statusFilter === "active" ? u.isActive : !u.isActive))
      .filter((u) => (q ? u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q) : true));
    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "email":
          cmp = a.email.localeCompare(b.email);
          break;
        case "role":
          cmp = a.role.localeCompare(b.role);
          break;
        case "status":
          cmp = Number(b.isActive) - Number(a.isActive);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
    return sorted;
  }, [users, query, roleFilter, statusFilter, sortField, sortAsc]);

  function cycleSortField() {
    const i = SORT_FIELDS.findIndex((f) => f.value === sortField);
    setSortField(SORT_FIELDS[(i + 1) % SORT_FIELDS.length].value);
  }

  async function patch(id: number, body: Record<string, unknown>, revert: () => void) {
    setBusyId(id);
    setErrors((e) => {
      const next = { ...e };
      delete next[id];
      return next;
    });
    try {
      const res = await fetch("/api/settings/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        revert();
        setErrors((e) => ({ ...e, [id]: data.message ?? "Update failed." }));
        return;
      }
      onUpdated(data.user);
    } catch {
      revert();
      setErrors((e) => ({ ...e, [id]: "Network error." }));
    } finally {
      setBusyId(null);
    }
  }

  function handleRole(u: AppUser, role: string) {
    if (role === u.role) return;
    const prev = u.role;
    const opt = roleOptions.find((o) => o.key === role);
    onUpdated({ ...u, role, roleLabel: opt?.label ?? role, baseRole: opt?.baseRole ?? "user" });
    void patch(u.id, { role }, () => onUpdated({ ...u, role: prev }));
  }

  function handleDashboardAccess(u: AppUser, grant: boolean) {
    onUpdated({ ...u, hasPerformanceAccess: grant });
    void patch(u.id, { grantPerformanceAccess: grant }, () => onUpdated({ ...u, hasPerformanceAccess: !grant }));
  }

  function handleStatus(u: AppUser, isActive: boolean) {
    onUpdated({ ...u, isActive });
    void patch(u.id, { isActive }, () => onUpdated({ ...u, isActive: !isActive }));
  }

  return (
    <section className="bg-white rounded-xl shadow-sm">
      <div className="space-y-4 px-6 pt-5 pb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-900">Accounts</h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-sm font-medium text-slate-600">
                {users.length}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Review roles and dashboard access, or select an account to edit its settings.
            </p>
          </div>
          <button
            onClick={onAddNew}
            className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            + Add user
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden>
                🔍
              </span>
              <input
                placeholder="Search by name or email"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-64 rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as RoleFilter)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All roles</option>
              {roleOptions.map((o) => (
                <option key={o.key} value={o.key}>{o.label}</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>
          <div className="flex items-center gap-1 text-sm text-slate-500">
            <span>Sort:</span>
            <button onClick={cycleSortField} className="font-medium text-slate-700 hover:underline">
              {SORT_FIELDS.find((f) => f.value === sortField)?.label}
            </button>
            <button
              onClick={() => setSortAsc((v) => !v)}
              title={sortAsc ? "Ascending" : "Descending"}
              className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-slate-100"
            >
              {sortAsc ? "↑" : "↓"}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 text-sm">
            {(
              [
                ["all", `All ${counts.all}`],
                ["active", `Active ${counts.active}`],
                ["deactivated", `Deactivated ${counts.deactivated}`],
              ] as [StatusFilter, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                onClick={() => setStatusFilter(value)}
                className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  statusFilter === value ? "bg-emerald-50 text-emerald-700" : "text-slate-500 hover:bg-slate-50"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="text-xs text-slate-400">Showing {rows.length} accounts</span>
        </div>
      </div>
      <div className="overflow-x-auto border-t border-slate-100">
        <table className="w-full text-sm">
          <thead className="text-[11px] uppercase tracking-wide text-slate-500">
            <tr className="border-b border-slate-100">
              <th className="px-4 py-2 text-left font-semibold">User</th>
              <th className="px-3 py-2 text-left font-semibold">Role</th>
              <th className="px-3 py-2 text-left font-semibold">Google sign-in</th>
              <th className="px-3 py-2 text-left font-semibold">Dashboard access</th>
              <th className="px-3 py-2 text-left font-semibold">Status</th>
              <th className="px-3 py-2 text-right font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-sm text-slate-400">
                  No accounts match.
                </td>
              </tr>
            )}
            {rows.map((u) => {
              const isSelf = u.id === currentUserId;
              const busy = busyId === u.id;
              const error = errors[u.id];
              return (
                <tr key={u.id} className={`border-b border-slate-50 align-top ${u.isActive ? "" : "opacity-60"}`}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
                        {initials(u.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          <span className="truncate">{u.name}</span>
                          {isSelf && <span className="text-[10px] uppercase text-slate-400">you</span>}
                        </div>
                        <div className="truncate text-xs text-slate-400">{u.email}</div>
                        <div className="truncate text-xs text-slate-400">
                          {u.roster ? (
                            <a href={`/settings/squad?member=${u.roster.memberId}`} className="hover:text-emerald-700 hover:underline">
                              Roster: {u.roster.squad ?? u.roster.tribe ?? u.roster.division}
                            </a>
                          ) : (
                            "Not on roster"
                          )}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <select
                      value={u.role}
                      disabled={isSelf || busy}
                      title={isSelf ? "You can't change your own role" : undefined}
                      onChange={(e) => handleRole(u, e.target.value)}
                      className={`rounded-lg border px-2 py-1 text-xs font-semibold uppercase disabled:opacity-60 ${ROLE_BADGE[u.role] ?? ROLE_BADGE[u.baseRole] ?? ROLE_BADGE.user}`}
                    >
                      {roleOptions.map((o) => (
                        <option key={o.key} value={o.key}>{o.label}</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-3">
                    {u.google ? (
                      <div>
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">Linked</span>
                        <div className="mt-0.5 text-xs text-slate-400" title={`Linked ${u.google.linkedAt.slice(0, 10)}`}>
                          {u.google.lastLoginAt ? `Last used ${u.google.lastLoginAt.slice(0, 10)}` : "Not used yet"}
                        </div>
                      </div>
                    ) : (
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-500" title="This person has not linked a Google account; they sign in with their password">
                        Not linked
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <Toggle
                        checked={u.role === "user" ? u.hasPerformanceAccess : true}
                        disabled={u.role !== "user" || busy}
                        title={u.role !== "user" ? "Granted automatically for this role" : undefined}
                        onChange={(v) => handleDashboardAccess(u, v)}
                      />
                      <span className="text-xs text-slate-500">
                        {u.role !== "user" ? "auto" : u.hasPerformanceAccess ? "granted" : "none"}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <Toggle
                        checked={u.isActive}
                        disabled={isSelf || busy}
                        title={isSelf ? "You can't deactivate yourself" : undefined}
                        onChange={(v) => handleStatus(u, v)}
                      />
                      <span className="text-xs text-slate-500">{u.isActive ? "Active" : "Deactivated"}</span>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right">
                    <button onClick={() => onEdit(u.id)} className="text-indigo-600 hover:underline text-sm font-medium">
                      Edit
                    </button>
                    {error && <p className="mt-1 text-xs text-red-600 max-w-[10rem] ml-auto">{error}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
