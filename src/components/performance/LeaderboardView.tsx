"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type Entry = {
  user_id: number;
  name: string;
  squad: string | null;
  tribe: string | null;
  role: string | null;
  completed_point: number;
  completed_task: number;
  defect_count: number;
  bug_count: number;
  score: number;
};

type SquadBudget = {
  key: string;
  member_count: number;
  bug_count: number;
  budget: number;
  over_budget: boolean;
};

type ApiResponse = {
  success: boolean;
  message?: string;
  period?: { start_date: string; end_date: string };
  bug_budget_per_squad?: number;
  top_completers?: Entry[];
  top_qa?: Entry[];
  squad_bug_budgets?: SquadBudget[];
  meta?: { member_count: number; empty: boolean };
};

export default function LeaderboardView({
  defaultStartDate,
  cacheMinutes,
  defaultBugBudget,
}: {
  defaultStartDate: string;
  cacheMinutes: number;
  defaultBugBudget: number;
}) {
  const [start, setStart] = useState(defaultStartDate);
  const [end, setEnd] = useState("");
  const [draftStart, setDraftStart] = useState(defaultStartDate);
  const [draftEnd, setDraftEnd] = useState("");
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ start_date: start });
      if (end) params.set("end_date", end);
      if (refresh) params.set("refresh", "true");
      try {
        const res = await fetch(`/api/performance/leaderboard?${params}`, { cache: "no-store" });
        const json = (await res.json()) as ApiResponse;
        if (!res.ok || !json.success) setError(json.message ?? "Failed to load leaderboard.");
        else setData(json);
      } catch {
        setError("Network error. Please try again.");
      } finally {
        setLoading(false);
      }
    },
    [start, end]
  );

  useEffect(() => {
    if (!start) return;
    // Defer so the effect doesn't synchronously setState (react-hooks/set-state-in-effect).
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load, start]);

  const applyRange = () => {
    setStart(draftStart);
    setEnd(draftEnd);
  };

  const completers = data?.top_completers ?? [];
  const qa = data?.top_qa ?? [];
  const budgets = data?.squad_bug_budgets ?? [];
  const budget = data?.bug_budget_per_squad ?? defaultBugBudget;
  const maxBugs = Math.max(budget, ...budgets.map((b) => b.bug_count), 1);

  return (
    <div className="max-w-[1100px] mx-auto px-4 py-4 space-y-4">
      <div className="bg-white rounded-xl shadow-sm px-6 py-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs text-slate-500 mb-1">Engineering · Recognition & quality</div>
          <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Leaderboard</h1>
          <p className="text-sm text-slate-500 mt-1">
            Top completers, top QA defect finders, and squad bug budget vs the configured limit.
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Start</label>
              <input
                type="date"
                value={draftStart}
                onChange={(e) => setDraftStart(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">End (optional)</label>
              <input
                type="date"
                value={draftEnd}
                min={draftStart}
                onChange={(e) => setDraftEnd(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
            <button
              type="button"
              onClick={applyRange}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
            >
              Apply
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <button
              type="button"
              onClick={() => load(true)}
              disabled={loading}
              className="rounded-full border border-slate-300 px-3 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              ⟳ Refresh
            </button>
            <span>Cached {cacheMinutes} min</span>
          </div>
          {data?.period && (
            <span className="text-xs text-slate-500">
              {data.period.start_date} → {data.period.end_date}
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-white rounded-xl shadow-sm px-6 py-8 text-sm text-red-600">{error}</div>
      )}

      {!error && loading && !data && (
        <div className="bg-white rounded-xl shadow-sm px-6 py-12 text-center text-sm text-slate-400">
          Loading leaderboard…
        </div>
      )}

      {!error && data?.meta?.empty && (
        <div className="bg-white rounded-xl shadow-sm px-6 py-12 text-center text-sm text-slate-500">
          No team activity in this period. Try widening the date range.
        </div>
      )}

      {!error && data && !data.meta?.empty && (
        <div className={`space-y-4 ${loading ? "opacity-50" : ""}`}>
          <div className="grid gap-4 md:grid-cols-2">
            <RankCard
              title="Top completers"
              hint="By completed story points"
              empty="No completers in range."
              rows={completers}
              primary={(e) => `${e.completed_point} pts`}
              secondary={(e) => `${e.completed_task} tasks · score ${e.score}`}
            />
            <RankCard
              title="Top QA"
              hint="By defects found (QA roster / test-engineer roles)"
              empty="No QA activity in range."
              rows={qa}
              primary={(e) => `${e.defect_count} def`}
              secondary={(e) => `${e.bug_count} bugs · score ${e.score}`}
            />
          </div>

          <div className="bg-white rounded-xl shadow-sm">
            <div className="px-6 pt-5 pb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-semibold text-slate-900">Squad bug budget</h2>
                <p className="text-xs text-slate-500">
                  Budget = {budget} bug{budget === 1 ? "" : "s"} per squad
                  {budget === 0 ? " (disabled)" : ""}. Over-budget squads highlight in red.
                </p>
              </div>
            </div>
            {budgets.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-slate-500">No squads in range.</div>
            ) : (
              <ul className="divide-y divide-slate-100 px-6 pb-5">
                {budgets.map((s) => {
                  const width = Math.min(100, (s.bug_count / maxBugs) * 100);
                  return (
                    <li key={s.key} className="py-3">
                      <div className="flex items-center justify-between gap-3 text-sm mb-1.5">
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900">{s.key}</span>
                          <span className="ml-2 text-xs text-slate-400">
                            {s.member_count} member{s.member_count === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="shrink-0 tabular-nums">
                          <span className={s.over_budget ? "font-semibold text-red-600" : "text-slate-700"}>
                            {s.bug_count}
                          </span>
                          <span className="text-slate-400"> / {s.budget || "—"}</span>
                          {s.over_budget && (
                            <span className="ml-2 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-700">
                              Over
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                        {/* scaleX rather than width — transform composites,
                            width relayouts every frame. Parent clips/rounds. */}
                        <div
                          className={`h-full w-full origin-left transition-transform duration-500 ease-[var(--ease-out)] ${
                            s.over_budget ? "bg-red-500" : "bg-slate-400"
                          }`}
                          style={{ transform: `scaleX(${Math.max(0, Math.min(100, width)) / 100})` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function RankCard({
  title,
  hint,
  empty,
  rows,
  primary,
  secondary,
}: {
  title: string;
  hint: string;
  empty: string;
  rows: Entry[];
  primary: (e: Entry) => string;
  secondary: (e: Entry) => string;
}) {
  return (
    <div className="bg-white rounded-xl shadow-sm">
      <div className="px-6 pt-5 pb-3">
        <h2 className="font-semibold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-500">{hint}</p>
      </div>
      {rows.length === 0 ? (
        <div className="px-6 py-10 text-center text-sm text-slate-500">{empty}</div>
      ) : (
        <ol className="divide-y divide-slate-100 px-2 pb-3">
          {rows.map((e, i) => (
            <li key={e.user_id}>
              <Link
                href={`/users/${e.user_id}/performance`}
                className="flex items-center gap-3 rounded-lg px-4 py-2.5 hover:bg-slate-50"
              >
                <span className="w-6 text-center text-xs font-semibold text-slate-400 tabular-nums">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-slate-900">{e.name}</div>
                  <div className="truncate text-xs text-slate-400">
                    {[e.squad, e.tribe, e.role].filter(Boolean).join(" · ") || "—"}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-semibold tabular-nums text-slate-900">{primary(e)}</div>
                  <div className="text-xs text-slate-400 tabular-nums">{secondary(e)}</div>
                </div>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
