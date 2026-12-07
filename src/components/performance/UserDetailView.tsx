"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

type Props = {
  userId: number;
  userName: string;
  defaultStartDate: string;
  defaultEndDate?: string;
  jiraBrowseBase: string;
  issuesPerPageOptions: string[];
  defaultPerPage: string;
};

type StatusLogEntry = { from: string | null; to: string; at: string; seconds: number | null };

type Issue = {
  issue_key: string;
  summary: string | null;
  created_date: string | null;
  updated_date: string | null;
  actual_start: string | null;
  actual_end: string | null;
  duration: string | null;
  type: string | null;
  status: string;
  story_point: number | null;
  estimated_story_point: number | null;
  effective_story_point: number;
  sprint_count: number;
  sprint: string | null;
  in_progress_duration: string | null;
  status_log: StatusLogEntry[];
  classification: string;
  workflow: "done" | "in_progress" | "backlog";
  assignee: string | null;
  engineer: string | null;
  tester: string | null;
  owner: string | null;
};

type StatusLogMap = Record<
  string,
  { in_progress_duration: string | null; status_log: StatusLogEntry[] }
>;

// Admin-only keys (score) are stripped server-side for non-admins.
type Quality = {
  defect_count: number;
  bug_count: number;
  carry_over_rate: number;
  avg_sprint: number;
  score?: number;
};

type ApiResponse = {
  success: boolean;
  message?: string;
  data?: {
    user: { id: number; name: string };
    throughput_scope: { squad_division: string; is_qa: boolean; assignee_rule: string; date_rule: string };
    metrics: {
      total_task: number;
      total_point: number;
      completed_point: number;
      working_days: number;
      expected_points: number;
      classification_breakdown: Record<string, number>;
      in_progress_duration_avg: string | null;
      in_progress_duration_total: string | null;
      in_progress_duration_issue_count: number;
    };
    quality: Quality;
    issues: Issue[];
    pagination: { current_page: number; total: number; last_page: number; from: number | null; to: number | null };
  };
};

const WORKFLOW_BADGE: Record<Issue["workflow"], string> = {
  done: "bg-emerald-50 text-emerald-700 border-emerald-200",
  in_progress: "bg-blue-50 text-blue-700 border-blue-200",
  backlog: "bg-amber-50 text-amber-700 border-amber-200",
};

const CLASSIFICATION_LABEL: Record<string, string> = {
  ON_TIME: "On time",
  UNDER_ESTIMATE: "Under estimate",
  OVER_ESTIMATE: "Over estimate",
  UNKNOWN: "Unknown",
};

// PRD §8 duration format, mirrored client-side for status-log entries.
function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "0m";
  if (seconds >= 86400) return `${Math.round((seconds / 86400) * 10) / 10}d`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round((seconds / 3600) * 10) / 10}h`;
}

/** "2026-07-06" or ISO timestamp → "Jul 6, 2026" */
function fmtDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** ISO timestamp → "Jul 6, 2026 09:36 AM" (two lines handled by the cell). */
function fmtDateTime(value: string | null): { date: string; time: string } | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return {
    date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    time: d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true }),
  };
}

/** Aggregate status-log transitions into ordered per-status totals. */
function statusTotals(log: StatusLogEntry[]): { status: string; seconds: number }[] {
  const order: string[] = [];
  const totals = new Map<string, number>();
  for (const e of log) {
    const names = [e.from, e.to].filter((n): n is string => !!n);
    for (const name of names) {
      if (!totals.has(name)) {
        totals.set(name, 0);
        order.push(name);
      }
    }
    if (e.from && e.seconds != null && e.seconds > 0) {
      totals.set(e.from, (totals.get(e.from) ?? 0) + e.seconds);
    }
  }
  return order.map((status) => ({ status, seconds: totals.get(status) ?? 0 }));
}

// Collapsible column groups. "Issue" (Key/Summary) is always visible so rows
// stay identifiable.
type GroupId = "timeline" | "work" | "metrics" | "people";

type ColDef = { id: string; label: string; align?: "right" };

const ISSUE_COLUMNS: ColDef[] = [
  { id: "key", label: "Key" },
  { id: "summary", label: "Summary" },
];

const GROUPS: { id: GroupId; label: string; columns: ColDef[] }[] = [
  {
    id: "timeline",
    label: "Timeline",
    columns: [
      { id: "created", label: "Created" },
      { id: "updated", label: "Updated" },
      { id: "actual_start", label: "Actual start" },
      { id: "actual_end", label: "Actual end" },
      { id: "in_progress", label: "In Progress", align: "right" },
      { id: "status_log", label: "Status log" },
    ],
  },
  {
    id: "work",
    label: "Work",
    columns: [
      { id: "type", label: "Type" },
      { id: "status", label: "Status" },
      { id: "sprint", label: "Sprint", align: "right" },
    ],
  },
  {
    id: "metrics",
    label: "Metrics",
    columns: [
      { id: "story_pt", label: "Story pt", align: "right" },
      { id: "est_pt", label: "Est. pt", align: "right" },
      { id: "work_duration", label: "Work duration", align: "right" },
    ],
  },
  {
    id: "people",
    label: "People",
    columns: [
      { id: "assignee", label: "Assignee" },
      { id: "engineer", label: "Engineer" },
      { id: "tester", label: "Tester" },
      { id: "owner", label: "Owner" },
    ],
  },
];

const DEFAULT_WIDTHS: Record<string, number> = {
  key: 110,
  summary: 300,
  created: 105,
  updated: 105,
  actual_start: 120,
  actual_end: 120,
  in_progress: 100,
  status_log: 190,
  type: 130,
  status: 120,
  sprint: 70,
  story_pt: 80,
  est_pt: 75,
  work_duration: 110,
  assignee: 130,
  engineer: 130,
  tester: 130,
  owner: 130,
};

const COLLAPSED_COL_WIDTH = 40;
const MIN_COL_WIDTH = 56;

/** Page numbers with ellipsis, e.g. [1, "…", 4, 5, 6, "…", 12]. */
function pageItems(current: number, last: number): (number | "…")[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const pages = new Set<number>([1, last, current - 1, current, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= last).sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push("…");
    out.push(p);
    prev = p;
  }
  return out;
}

export default function UserDetailView(props: Props) {
  // Applied filters — the only ones that trigger API fetches.
  const [start, setStart] = useState(props.defaultStartDate);
  const [end, setEnd] = useState(props.defaultEndDate ?? "");
  const [search, setSearch] = useState("");
  // Draft filters — bound to the inputs; committed via "Apply" (or Enter in
  // the search box), so mid-typing date values don't fire fetches.
  const [draftStart, setDraftStart] = useState(props.defaultStartDate);
  const [draftEnd, setDraftEnd] = useState(props.defaultEndDate ?? "");
  const [draftSearch, setDraftSearch] = useState("");
  const [perPage, setPerPage] = useState(props.defaultPerPage);
  const [page, setPage] = useState(1);
  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [statusLogs, setStatusLogs] = useState<StatusLogMap>({});
  const [collapsed, setCollapsed] = useState<Record<GroupId, boolean>>({
    timeline: false,
    work: false,
    metrics: false,
    people: false,
  });
  const [colWidths, setColWidths] = useState<Record<string, number>>(DEFAULT_WIDTHS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const statusLogAbortRef = useRef<AbortController | null>(null);

  const filtersDirty =
    draftStart !== start || draftEnd !== end || draftSearch.trim() !== search;

  function applyFilters() {
    setPage(1);
    setStart(draftStart);
    setEnd(draftEnd);
    setSearch(draftSearch.trim());
  }

  async function exportCsv() {
    setExporting(true);
    setError(null);
    const params = new URLSearchParams({ start_date: start, format: "csv" });
    if (end) params.set("end_date", end);
    if (search) params.set("search", search);
    try {
      const res = await fetch(`/api/users/${props.userId}/performance/export?${params}`);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.message ?? "Failed to export CSV.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(cd);
      const filename = match?.[1] ?? `performance-user_${start}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError("Network error while exporting. Please try again.");
    } finally {
      setExporting(false);
    }
  }

  const load = useCallback(
    async (refresh = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        start_date: start,
        page: String(page),
        per_page: perPage,
      });
      if (end) params.set("end_date", end);
      if (search) params.set("search", search);
      if (refresh) params.set("refresh", "true");
      try {
        const res = await fetch(`/api/users/${props.userId}/performance?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data: ApiResponse = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load performance data.");
          setResp(null);
        } else {
          setResp(data);
        }
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [start, end, search, page, perPage, props.userId]
  );

  // Per-issue status logs come from a slower changelog-backed endpoint (§3.5);
  // fetched separately so the table renders without waiting on it.
  const loadStatusLogs = useCallback(
    async (refresh = false) => {
      statusLogAbortRef.current?.abort();
      const controller = new AbortController();
      statusLogAbortRef.current = controller;
      const params = new URLSearchParams({ start_date: start });
      if (end) params.set("end_date", end);
      if (refresh) params.set("refresh", "true");
      try {
        const res = await fetch(`/api/users/${props.userId}/performance/status-log?${params}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (res.ok && data.success && data.data?.issues) {
          setStatusLogs(data.data.issues as StatusLogMap);
        }
      } catch {
        // status log is progressive enhancement — the table stays usable
      }
    },
    [start, end, props.userId]
  );

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load, start]);

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => {
      void loadStatusLogs();
    }, 0);
    return () => clearTimeout(t);
  }, [loadStatusLogs, start]);

  const d = resp?.data;
  const m = d?.metrics;

  const toggleGroup = (id: GroupId) =>
    setCollapsed((c) => ({ ...c, [id]: !c[id] }));

  const startResize = (colId: string, e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = colWidths[colId] ?? 120;
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(MIN_COL_WIDTH, startWidth + ev.clientX - startX);
      setColWidths((cw) => ({ ...cw, [colId]: w }));
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.classList.remove("col-resizing");
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.classList.add("col-resizing");
  };

  // Flat list of visible leaf columns — drives the <colgroup> so resizing and
  // group collapsing stay in sync with the fixed table layout.
  const visibleCols: { id: string; width: number }[] = [
    ...ISSUE_COLUMNS.map((c) => ({ id: c.id, width: colWidths[c.id] ?? 120 })),
    ...GROUPS.flatMap((g) =>
      collapsed[g.id]
        ? [{ id: `${g.id}__collapsed`, width: COLLAPSED_COL_WIDTH }]
        : g.columns.map((c) => ({ id: c.id, width: colWidths[c.id] ?? 120 }))
    ),
  ];
  const tableWidth = visibleCols.reduce((s, c) => s + c.width, 0);

  const resizeHandle = (colId: string) => (
    <span
      onMouseDown={(e) => startResize(colId, e)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setColWidths((cw) => ({ ...cw, [colId]: DEFAULT_WIDTHS[colId] ?? 120 }));
      }}
      title="Drag to resize · double-click to reset"
      className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize select-none hover:bg-indigo-400/50 active:bg-indigo-500/60"
    />
  );

  return (
    <div className="max-w-[1100px] mx-auto px-4 py-4 space-y-4">
        {/* Header */}
        <div className="bg-white rounded-xl shadow-sm px-6 py-5 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <Link href="/performance" className="text-xs text-indigo-600 hover:underline">
                ← Back to team dashboard
              </Link>
              <Link
                href={`/performance/people/${props.userId}?start_date=${start}${end ? `&end_date=${end}` : ""}`}
                className="text-xs text-indigo-600 hover:underline"
              >
                Rhythm & quality →
              </Link>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-1">
              {props.userName}
            </h1>
            {d && (
              <p className="text-xs text-slate-500 mt-1">
                {d.throughput_scope.squad_division}
                {d.throughput_scope.is_qa && " · QA (credited as assignee or tester)"}
                {" · "}
                {d.throughput_scope.date_rule}
              </p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1.5">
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
                onClick={applyFilters}
                disabled={loading}
                className={`rounded-lg px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:opacity-60 ${
                  filtersDirty ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"
                }`}
              >
                Apply
              </button>
              <button
                onClick={() => {
                  void load(true);
                  void loadStatusLogs(true);
                }}
                disabled={loading}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                ⟳ Refresh
              </button>
              <button
                type="button"
                onClick={() => void exportCsv()}
                disabled={loading || exporting}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {exporting ? "…" : "↓"} Export CSV
              </button>
            </div>
            {filtersDirty && (
              <span className="text-xs font-medium text-amber-600">
                Filter changes not applied yet
              </span>
            )}
          </div>
        </div>

        {error && (
          <div className="bg-white rounded-xl shadow-sm px-6 py-8 text-sm text-red-600">{error}</div>
        )}

        {/* Metrics */}
        {m && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="bg-white rounded-xl shadow-sm p-4">
              <div className="text-xs text-slate-500 mb-1">Total tasks</div>
              <div className="text-2xl font-bold text-slate-900">{m.total_task}</div>
            </div>
            <div className="bg-white rounded-xl shadow-sm p-4">
              <div className="text-xs text-slate-500 mb-1">Assigned points</div>
              <div className="text-2xl font-bold text-slate-900">{m.total_point}</div>
            </div>
            <div className="bg-white rounded-xl shadow-sm p-4">
              <div className="text-xs text-slate-500 mb-1">Completed points</div>
              <div className="text-2xl font-bold text-emerald-700">{m.completed_point}</div>
            </div>
            <div className="bg-white rounded-xl shadow-sm p-4">
              <div className="text-xs text-slate-500 mb-1">Expected points</div>
              <div className="text-2xl font-bold text-slate-900">{m.expected_points}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">{m.working_days} working days</div>
            </div>
            <div className="bg-white rounded-xl shadow-sm p-4 sm:col-span-2">
              <div className="text-xs text-slate-500 mb-2">Estimation accuracy</div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(m.classification_breakdown).map(([k, v]) => (
                  <span key={k} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-600">
                    {CLASSIFICATION_LABEL[k] ?? k}: <strong>{v}</strong>
                  </span>
                ))}
              </div>
            </div>
            <div className="bg-white rounded-xl shadow-sm p-4 sm:col-span-2">
              <div className="text-xs text-slate-500 mb-1">Time in progress</div>
              <div className="text-sm text-slate-700">
                avg <strong>{m.in_progress_duration_avg ?? "—"}</strong> · total{" "}
                <strong>{m.in_progress_duration_total ?? "—"}</strong> ·{" "}
                {m.in_progress_duration_issue_count} issue(s) with data
              </div>
            </div>
            {d?.quality && d.quality.score !== undefined && (
              <>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-xs text-slate-500 mb-1">Quality</div>
                  <div className="flex items-end gap-4">
                    <div>
                      <div className="text-2xl font-bold text-slate-900">{d.quality.defect_count ?? 0}</div>
                      <div className="text-[11px] text-pink-600">Def</div>
                    </div>
                    <div>
                      <div className="text-2xl font-bold text-slate-900">{d.quality.bug_count ?? 0}</div>
                      <div className="text-[11px] text-pink-600">Bug</div>
                    </div>
                  </div>
                </div>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-xs text-slate-500 mb-1">Carry-over</div>
                  <div className="text-2xl font-bold text-slate-900">
                    {d.quality.carry_over_rate != null
                      ? `${Math.round(d.quality.carry_over_rate * 1000) / 10}%`
                      : "—"}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">issues spanning &gt;1 sprint</div>
                </div>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-xs text-slate-500 mb-1">Avg SP</div>
                  <div className="text-2xl font-bold text-slate-900">{d.quality.avg_sprint ?? 0}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">avg sprints per carried-over issue</div>
                </div>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-xs text-slate-500 mb-1">Score</div>
                  <div className="text-2xl font-bold text-indigo-700">
                    {(d.quality.score ?? 0).toFixed(2)}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">completed − defects − 2×bugs</div>
                </div>
              </>
            )}
          </div>
        )}

        {/* Issues */}
        <div className="bg-white rounded-xl shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-3">
            <h2 className="font-semibold text-slate-900">Issues</h2>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={draftSearch}
                onChange={(e) => setDraftSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyFilters();
                }}
                placeholder="Search key, summary, status… (Enter to apply)"
                className="w-64 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
              <select
                value={perPage}
                onChange={(e) => {
                  setPerPage(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700"
              >
                {props.issuesPerPageOptions.map((o) => (
                  <option key={o} value={o}>{o === "all" ? "All" : `${o} / page`}</option>
                ))}
              </select>
            </div>
          </div>

          {!loading && d && d.issues.length === 0 && (
            <div className="px-6 py-10 text-center text-sm text-slate-500">
              No issues match this search/period.
            </div>
          )}

          {d && d.issues.length > 0 && (
            <div className="overflow-x-auto border-t border-slate-100">
              <table className="min-w-full table-fixed text-sm" style={{ width: tableWidth }}>
                <colgroup>
                  {visibleCols.map((c) => (
                    <col key={c.id} style={{ width: c.width }} />
                  ))}
                </colgroup>
                <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-center">
                    <th colSpan={2} className="px-4 py-2 font-semibold border-r border-slate-200">Issue</th>
                    {GROUPS.map((g) => (
                      <th
                        key={g.id}
                        colSpan={collapsed[g.id] ? 1 : g.columns.length}
                        className="px-1 py-1 font-semibold border-r border-slate-200 last:border-r-0"
                      >
                        <button
                          onClick={() => toggleGroup(g.id)}
                          title={collapsed[g.id] ? `Expand ${g.label}` : `Collapse ${g.label}`}
                          className="w-full truncate rounded px-2 py-1 uppercase tracking-wide hover:bg-slate-200/60 hover:text-slate-700"
                        >
                          {collapsed[g.id] ? "▸" : `▾ ${g.label}`}
                        </button>
                      </th>
                    ))}
                  </tr>
                  <tr className="border-b border-slate-100">
                    {ISSUE_COLUMNS.map((c, idx) => (
                      <th
                        key={c.id}
                        className={`relative px-3 py-2 text-left font-semibold ${
                          idx === ISSUE_COLUMNS.length - 1 ? "border-r border-slate-200" : ""
                        }`}
                      >
                        {c.label}
                        {resizeHandle(c.id)}
                      </th>
                    ))}
                    {GROUPS.map((g) =>
                      collapsed[g.id] ? (
                        <th
                          key={g.id}
                          className="px-2 py-2 text-center font-normal text-slate-300 border-r border-slate-200 last:border-r-0"
                        >
                          ⋯
                        </th>
                      ) : (
                        g.columns.map((col, idx) => (
                          <th
                            key={col.id}
                            className={`relative px-3 py-2 font-semibold ${
                              col.align === "right" ? "text-right" : "text-left"
                            } ${idx === g.columns.length - 1 ? "border-r border-slate-200 last:border-r-0" : ""}`}
                          >
                            <span className="block truncate">{col.label}</span>
                            {resizeHandle(col.id)}
                          </th>
                        ))
                      )
                    )}
                  </tr>
                </thead>
                <tbody className={loading ? "opacity-50" : ""}>
                  {d.issues.map((i) => {
                    const log =
                      i.status_log.length > 0
                        ? i.status_log
                        : statusLogs[i.issue_key]?.status_log ?? [];
                    const totals = statusTotals(log);
                    const inProgress =
                      i.in_progress_duration ??
                      statusLogs[i.issue_key]?.in_progress_duration ??
                      null;
                    const startDt = fmtDateTime(i.actual_start);
                    const endDt = fmtDateTime(i.actual_end);
                    const placeholder = (
                      <td className="px-2 py-2.5 text-center text-slate-300 border-r border-slate-100 last:border-r-0">
                        ⋯
                      </td>
                    );
                    return (
                      <tr key={i.issue_key} className="border-b border-slate-50 hover:bg-slate-50/60 align-top">
                        <td className="px-4 py-2.5 font-medium">
                          {props.jiraBrowseBase ? (
                            <a
                              href={`${props.jiraBrowseBase}/browse/${i.issue_key}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-indigo-600 hover:underline"
                            >
                              {i.issue_key} ↗
                            </a>
                          ) : (
                            i.issue_key
                          )}
                        </td>
                        <td
                          className="px-3 py-2.5 text-slate-700 break-words border-r border-slate-100"
                          title={i.summary ?? ""}
                        >
                          {i.summary ?? "—"}
                        </td>
                        {collapsed.timeline ? (
                          placeholder
                        ) : (
                          <>
                            <td className="px-3 py-2.5 text-slate-600">{fmtDate(i.created_date)}</td>
                            <td className="px-3 py-2.5 text-slate-600">{fmtDate(i.updated_date)}</td>
                            <td className="px-3 py-2.5 text-slate-600">
                              {startDt ? (
                                <>
                                  {startDt.date}
                                  <div className="text-[11px] text-slate-400">{startDt.time}</div>
                                </>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              {endDt ? (
                                <>
                                  {endDt.date}
                                  <div className="text-[11px] text-slate-400">{endDt.time}</div>
                                </>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                              {inProgress ?? "—"}
                            </td>
                            <td className="px-3 py-2.5 border-r border-slate-100">
                              {totals.length > 0 ? (
                                <div className="space-y-0.5">
                                  {totals.map((t) => (
                                    <div key={t.status} className="flex items-center justify-between gap-4 text-xs">
                                      <span className="text-slate-500">{t.status}</span>
                                      <span className="font-medium text-slate-700">{fmtDuration(t.seconds)}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          </>
                        )}
                        {collapsed.work ? (
                          placeholder
                        ) : (
                          <>
                            <td className="px-3 py-2.5">
                              <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700">
                                {i.type ?? "—"}
                              </span>
                            </td>
                            <td className="px-3 py-2.5">
                              <span className={`rounded-full border px-2 py-0.5 text-[11px] ${WORKFLOW_BADGE[i.workflow]}`}>
                                {i.status}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right text-slate-600 border-r border-slate-100">
                              {i.sprint_count}
                            </td>
                          </>
                        )}
                        {collapsed.metrics ? (
                          placeholder
                        ) : (
                          <>
                            <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                              {i.story_point ?? "—"}
                            </td>
                            <td className="px-3 py-2.5 text-right text-slate-600">
                              {i.estimated_story_point ?? "—"}
                            </td>
                            <td className="px-3 py-2.5 text-right text-slate-600 border-r border-slate-100">
                              {i.duration ?? "—"}
                            </td>
                          </>
                        )}
                        {collapsed.people ? (
                          placeholder
                        ) : (
                          <>
                            <td className="px-3 py-2.5 text-slate-600">{i.assignee ?? "Unassigned"}</td>
                            <td className="px-3 py-2.5 text-slate-600">{i.engineer ?? "Unassigned"}</td>
                            <td className="px-3 py-2.5 text-slate-600">{i.tester ?? "Unassigned"}</td>
                            <td className="px-3 py-2.5 text-slate-600">{i.owner ?? "Unassigned"}</td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {d && d.pagination.total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-t border-slate-100 text-sm">
              <span className="text-slate-500">
                Showing {d.pagination.from}–{d.pagination.to} of {d.pagination.total}
              </span>
              {d.pagination.last_page > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={d.pagination.current_page <= 1 || loading}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    ←
                  </button>
                  {pageItems(d.pagination.current_page, d.pagination.last_page).map((item, idx) =>
                    item === "…" ? (
                      <span key={`gap-${idx}`} className="px-1.5 text-slate-400">
                        …
                      </span>
                    ) : (
                      <button
                        key={item}
                        onClick={() => setPage(item)}
                        disabled={loading}
                        className={`min-w-[34px] rounded-lg border px-2.5 py-1.5 ${
                          item === d.pagination.current_page
                            ? "border-indigo-600 bg-indigo-600 font-semibold text-white"
                            : "border-slate-300 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {item}
                      </button>
                    )
                  )}
                  <button
                    onClick={() => setPage((p) => p + 1)}
                    disabled={d.pagination.current_page >= d.pagination.last_page || loading}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    →
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
    </div>
  );
}
