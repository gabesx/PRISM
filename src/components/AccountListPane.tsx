"use client";

import { useMemo, useState } from "react";
import type { ManagedAccount } from "./UserAccessWorkspace";

const ROLE_BADGE: Record<string, string> = {
  admin: "bg-purple-50 text-purple-700 border-purple-200",
  supervisor: "bg-blue-50 text-blue-700 border-blue-200",
  manager: "bg-emerald-50 text-emerald-700 border-emerald-200",
  user: "bg-slate-50 text-slate-600 border-slate-200",
};

type StatusFilter = "all" | "active" | "deactivated";

const PREVIEW_COUNT = 8;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export default function AccountListPane({
  accounts,
  currentUserId,
  selectedId,
  onSelect,
  onBack,
  onAddNew,
  creating,
}: {
  accounts: ManagedAccount[];
  currentUserId: number;
  selectedId: number | null;
  onSelect: (id: number) => void;
  onBack: () => void;
  onAddNew: () => void;
  creating: boolean;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [expanded, setExpanded] = useState(false);

  const counts = useMemo(
    () => ({
      all: accounts.length,
      active: accounts.filter((a) => a.isActive).length,
      deactivated: accounts.filter((a) => !a.isActive).length,
    }),
    [accounts]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts
      .filter((a) => (filter === "all" ? true : filter === "active" ? a.isActive : !a.isActive))
      .filter((a) => (q ? a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q) : true));
  }, [accounts, filter, query]);

  const displayed = expanded ? visible : visible.slice(0, PREVIEW_COUNT);

  return (
    <section className="bg-white rounded-xl shadow-sm p-6 space-y-4">
      <button onClick={onBack} className="text-sm text-slate-500 hover:underline">
        ← Back to accounts
      </button>

      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-slate-900">
          Accounts <span className="text-base font-normal text-slate-400">{accounts.length}</span>
        </h2>
        <button
          onClick={onAddNew}
          className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          + Add user
        </button>
      </div>

      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden>
          🔍
        </span>
        <input
          placeholder="Search name or email"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setExpanded(true);
          }}
          className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
      </div>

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
            onClick={() => {
              setFilter(value);
              setExpanded(false);
            }}
            className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
              filter === value ? "bg-emerald-50 text-emerald-700" : "text-slate-500 hover:bg-slate-50"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div>
        <div className="flex items-center justify-between border-b border-slate-100 px-1 pb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          <span>User</span>
          <span>Role · Status</span>
        </div>

        {visible.length === 0 && <p className="px-1 py-4 text-sm text-slate-400">No accounts match.</p>}

        <div className="divide-y divide-slate-100">
          {displayed.map((a) => {
            const active = a.id === selectedId && !creating;
            return (
              <button
                key={a.id}
                onClick={() => onSelect(a.id)}
                className={`flex w-full items-center justify-between gap-3 border-l-4 px-3 py-3 text-left transition-colors ${
                  active ? "border-emerald-500 bg-emerald-50/60" : "border-transparent hover:bg-slate-50"
                } ${a.isActive ? "" : "opacity-60"}`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                      active ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {initials(a.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <span className="truncate">{a.name}</span>
                      {a.id === currentUserId && <span className="text-xs font-normal text-slate-400">(you)</span>}
                    </div>
                    <div className="truncate text-xs text-slate-400">{a.email}</div>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${ROLE_BADGE[a.role] ?? ROLE_BADGE[a.baseRole] ?? ROLE_BADGE.user}`}>
                    {a.roleLabel}
                  </span>
                  <div className="mt-1 flex items-center justify-end gap-1 text-xs text-slate-500">
                    <span className={`h-1.5 w-1.5 rounded-full ${a.isActive ? "bg-emerald-500" : "bg-red-400"}`} />
                    {a.isActive ? "Active" : "Deactivated"}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {!expanded && visible.length > PREVIEW_COUNT && (
          <button
            onClick={() => setExpanded(true)}
            className="mt-3 flex items-center gap-1 text-sm font-medium text-emerald-700 hover:underline"
          >
            View all {visible.length} accounts <span aria-hidden>→</span>
          </button>
        )}
      </div>
    </section>
  );
}
