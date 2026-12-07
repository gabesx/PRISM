"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import RollupTable, { type RollupRow } from "./RollupTable";
import Charts from "./Charts";
import TeamDrillDownModal, { type DrillTarget } from "./TeamDrillDownModal";
import AttentionStrip, { type Attention } from "./AttentionStrip";
import SyncAgeChip from "./SyncAgeChip";
import DataFreshnessChip from "./DataFreshnessChip";
import AlertsBanner from "./AlertsBanner";
import PeopleTrendline from "./PeopleTrendline";
import { canViewPeopleTrendline } from "@/lib/performance/peopleTrendline";

type Props = {
  defaultStartDate: string;
  isAdmin: boolean;
  role: string;
  perPage: number;
  cacheMinutes: number;
  showKpiStatus: boolean;
  backfillEnabled: boolean;
};

type Row = Record<string, unknown> & {
  user_id: number;
  name: string;
  role: string | null;
  tribe: string | null;
  squad: string | null;
  completion_rate: number;
  total_task: number;
  total_point: number;
  in_progress_task: number;
  in_progress_point: number;
  completed_task: number;
  completed_point: number;
  backlog_task: number;
  backlog_point: number;
  kpi_state?: "red" | "yellow" | "green";
  utilization_status?: string;
  defect_count?: number;
  defect_count_ac?: number;
  defect_count_non_ac?: number;
  bug_count?: number;
  bug_count_ac?: number;
  bug_count_non_ac?: number;
  carry_over_rate?: number;
  avg_sprint?: number;
  score?: number;
  confluence_created?: number;
  confluence_updated?: number;
  github_pr_total?: number;
};

type ApiResponse = {
  success: boolean;
  message?: string;
  period?: {
    start_date: string;
    end_date: string;
    working_days: number;
    expected_points: number;
  };
  summary?: Record<string, number> & {
    work_status_breakdown?: {
      backlog_point: number;
      in_progress_point: number;
      completed_point: number;
      backlog_task: number;
      in_progress_task: number;
      completed_task: number;
    };
  };
  comparison?: {
    start_date: string;
    end_date: string;
    member_count: number;
    deltas: Record<string, { previous: number; change: number; percent: number | null } | null>;
  } | null;
  sync?: { at: string | null; label: string };
  rollups?: { squads: RollupRow[]; tribes: RollupRow[] };
  data?: Row[];
  meta?: {
    empty_reason: string | null;
    message: string | null;
    pagination: { current_page: number; total: number; last_page: number; from: number | null; to: number | null };
    filter_options: { tribes: string[]; squads: string[] };
    health_counts: { red: number; yellow: number; green: number } | null;
    attention?: Attention | null;
    estimation_breakdown: {
      ON_TIME: number;
      UNDER_ESTIMATE: number;
      OVER_ESTIMATE: number;
      UNKNOWN: number;
    } | null;
    confluence_enabled?: boolean;
    confluence_warning?: string | null;
  };
};

const KPI_LABEL = { red: "Behind", yellow: "Progressing", green: "On track" } as const;
const KPI_BADGE = {
  red: "bg-red-50 text-red-700 border-red-200",
  yellow: "bg-amber-50 text-amber-700 border-amber-200",
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
} as const;

// Presentation-only helpers for the redesigned layout.
const ICON_PROPS = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function KpiCard({
  label,
  tone,
  icon,
  children,
}: {
  label: string;
  tone: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-200/90 bg-gradient-to-b from-white to-slate-50/40 p-4 transition-colors hover:border-slate-300">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span className={`flex h-6 w-6 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
      </div>
      {children}
    </div>
  );
}

const KPI_VALUE = "my-2 text-2xl font-bold tracking-tight tabular-nums text-slate-900";
const FIELD =
  "rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30";

type KpiDelta = { previous: number; change: number; percent: number | null } | null | undefined;

// Change versus the previous period. `goodWhen` says which direction is an improvement; null = neutral (capacity and
// assigned points move with scheduling, so colouring them would imply a verdict that isn't there).
function DeltaBadge({
  delta,
  goodWhen,
  format,
  periodLabel,
}: {
  delta: KpiDelta;
  goodWhen: "up" | "down" | null;
  format: (n: number) => string;
  periodLabel: string;
}) {
  if (!delta) return null;
  const flat = Math.abs(delta.change) < 1e-9;
  const up = delta.change > 0;
  const tone = flat || goodWhen === null ? "text-slate-500" : (up ? "up" : "down") === goodWhen ? "text-emerald-600" : "text-red-600";
  const amount = format(Math.abs(delta.change));
  const rel = delta.percent == null ? "" : ` (${Math.round(Math.abs(delta.percent) * 100)}%)`;
  return (
    <div
      className={`mt-1 text-xs font-medium ${tone}`}
      title={`${periodLabel}: ${format(delta.previous)}`}
    >
      {flat ? "● no change" : `${up ? "▲" : "▼"} ${amount}${rel}`} <span className="font-normal text-slate-400">vs previous</span>
    </div>
  );
}

function pct(v: number | undefined): string {
  return v == null ? "—" : `${Math.round(v * 1000) / 10}%`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

// Whether the Quality header shows Def/Bug totals or their AC / non-AC split
// — persisted so a reviewer's chosen density survives a reload.
const QUALITY_EXPANDED_KEY = "performance.team.quality_expanded";

function readQualityExpanded(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(QUALITY_EXPANDED_KEY) === "1";
  } catch {
    return false; // private-browsing / storage-disabled — just default collapsed
  }
}

const SortHeaderContext = createContext<{
  sort: string;
  sortDir: "asc" | "desc";
  onToggle: (col: string) => void;
} | null>(null);

function SortTh({
  col,
  children,
  className = "",
  rowSpan,
  colSpan,
  title,
}: {
  col: string;
  children: string;
  className?: string;
  rowSpan?: number;
  colSpan?: number;
  title?: string;
}) {
  const ctx = useContext(SortHeaderContext);
  if (!ctx) throw new Error("SortTh requires SortHeaderContext");
  const indicator = ctx.sort === col ? (ctx.sortDir === "asc" ? " ▲" : " ▼") : "";
  return (
    <th
      rowSpan={rowSpan}
      colSpan={colSpan}
      title={title}
      onClick={() => ctx.onToggle(col)}
      className={`${className} font-semibold cursor-pointer select-none`}
    >
      {children}
      {indicator}
    </th>
  );
}

// A count that opens a drill-down list when non-zero; plain text otherwise.
function DrillNumber({ value, onClick }: { value: number; onClick: () => void }) {
  if (value <= 0) return <>{value}</>;
  return (
    <button
      type="button"
      onClick={onClick}
      className="font-mono tabular-nums font-semibold text-indigo-600 underline decoration-indigo-300 decoration-dotted underline-offset-2 transition-[color,transform] duration-[160ms] ease-[var(--ease-out)] hover:text-indigo-800 active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
    >
      {value}
    </button>
  );
}

export default function TeamDashboard(props: Props) {
  // Applied filters — the only ones that trigger a (slow) API fetch.
  const [start, setStart] = useState(props.defaultStartDate);
  const [end, setEnd] = useState("");
  const [tribe, setTribe] = useState("");
  const [squad, setSquad] = useState("");
  const [search, setSearch] = useState("");
  // Draft filters — bound to the inputs; committed via "Apply filters"
  // (or Enter in the search box) so each keystroke doesn't refetch.
  const [draftStart, setDraftStart] = useState(props.defaultStartDate);
  const [draftEnd, setDraftEnd] = useState("");
  const [draftTribe, setDraftTribe] = useState("");
  const [draftSquad, setDraftSquad] = useState("");
  const [draftSearch, setDraftSearch] = useState("");
  const [health, setHealth] = useState("all");
  const [compare, setCompare] = useState(false);
  const [groupView, setGroupView] = useState<"people" | "squads" | "tribes">("people");
  const [page, setPage] = useState(1);
  // Score is an admin-only sort (§2.3); non-admins default to name.
  const [sort, setSort] = useState(props.isAdmin ? "score" : "name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [backfilling, setBackfilling] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [qualityExpanded, setQualityExpanded] = useState(readQualityExpanded);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(QUALITY_EXPANDED_KEY, qualityExpanded ? "1" : "0");
    } catch {
      // storage disabled — the toggle still works for this session, just doesn't persist
    }
  }, [qualityExpanded]);

  const filtersDirty =
    draftStart !== start ||
    draftEnd !== end ||
    draftTribe !== tribe ||
    draftSquad !== squad ||
    draftSearch.trim() !== search;

  function applyFilters() {
    setPage(1);
    setStart(draftStart);
    setEnd(draftEnd);
    setTribe(draftTribe);
    setSquad(draftSquad);
    setSearch(draftSearch.trim());
  }

  // Drill from a rollup row into the people view, filtered to that group.
  function drillInto(key: string) {
    if (groupView === "squads") {
      setSquad(key);
      setDraftSquad(key);
    } else if (groupView === "tribes") {
      setTribe(key);
      setDraftTribe(key);
    }
    setPage(1);
    setGroupView("people");
  }

  // The applied filters only (never the drafts, page or sort): the trendline covers everyone they match, not one page.
  const trendlineQuery = useMemo(() => {
    const params = new URLSearchParams({ start_date: start });
    if (end) params.set("end_date", end);
    if (tribe) params.set("tribe", tribe);
    if (squad) params.set("squad", squad);
    if (search) params.set("search", search);
    if (props.isAdmin && health !== "all") params.set("health", health);
    return params.toString();
  }, [start, end, tribe, squad, search, health, props.isAdmin]);

  const load = useCallback(
    async (refresh = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ start_date: start, page: String(page), sort, sort_dir: sortDir });
      if (end) params.set("end_date", end);
      if (tribe) params.set("tribe", tribe);
      if (squad) params.set("squad", squad);
      if (search) params.set("search", search);
      if (props.isAdmin && health !== "all") params.set("health", health);
      if (refresh) params.set("refresh", "true");
      if (compare) params.set("compare", "previous");
      try {
        const res = await fetch(`/api/performance?${params}`, { cache: "no-store", signal: controller.signal });
        const data: ApiResponse = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load performance data.");
          setResp(null);
        } else {
          setResp(data);
          setUpdatedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
        }
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [start, end, tribe, squad, search, health, page, sort, sortDir, compare, props.isAdmin]
  );

  useEffect(() => {
    if (!start) return;
    // Defer so the effect doesn't synchronously setState (react-hooks/set-state-in-effect).
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load, start]);

  // Presets apply immediately (one deliberate click = one fetch) and keep
  // the drafts in sync so the inputs reflect the active range.
  function applyPreset(preset: "quarter" | "month" | "30days") {
    let newStart = props.defaultStartDate;
    if (preset === "month") newStart = `${todayStr().slice(0, 7)}-01`;
    else if (preset === "30days") {
      const d = new Date();
      d.setDate(d.getDate() - 30);
      newStart = d.toISOString().slice(0, 10);
    }
    setPage(1);
    setDraftStart(newStart);
    setDraftEnd("");
    setStart(newStart);
    setEnd("");
  }

  async function runBackfill() {
    setBackfilling(true);
    try {
      // The server stops at a time budget and hands back a cursor: keep going until it reports the run complete (bounded, so a stuck run can't loop forever).
      let resumeAfter: string | null = null;
      for (let i = 0; i < 100; i++) {
        const res: Response = await fetch("/api/performance/backfill", {
          method: "POST",
          ...(resumeAfter ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resume_after: resumeAfter }) } : {}),
        });
        const next: string | null = res.ok ? ((await res.json().catch(() => null))?.next_cursor ?? null) : null;
        if (!next || next === resumeAfter) break;
        resumeAfter = next;
      }
      await load(true);
    } finally {
      setBackfilling(false);
    }
  }

  async function exportCsv() {
    setExporting(true);
    setError(null);
    const params = new URLSearchParams({ start_date: start, format: "csv", sort, sort_dir: sortDir });
    if (end) params.set("end_date", end);
    if (tribe) params.set("tribe", tribe);
    if (squad) params.set("squad", squad);
    if (search) params.set("search", search);
    if (props.isAdmin && health !== "all") params.set("health", health);
    try {
      const res = await fetch(`/api/performance/export?${params}`, { cache: "no-store" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.message ?? "Failed to export CSV.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(cd);
      const filename = match?.[1] ?? `performance-team_${start}.csv`;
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

  function toggleSort(col: string) {
    if (sort === col) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else {
      setSort(col);
      setSortDir(col === "name" ? "asc" : "desc");
    }
    setPage(1);
  }

  const rows = resp?.data ?? [];
  const cmp = compare ? resp?.comparison : null;
  const cmpLabel = cmp ? `${cmp.start_date} → ${cmp.end_date}` : "";
  const fmtPct = (n: number) => `${(n * 100).toFixed(1)} pp`;
  const fmtNum = (n: number) => String(Math.round(n * 100) / 100);
  const summary = resp?.summary ?? {};
  const period = resp?.period;
  const meta = resp?.meta;
  const hc = meta?.health_counts;
  const admin = props.isAdmin;
  // Null when the viewer isn't an admin or the setting is off. On an empty
  // period there is nobody to talk to, so the strip stays out of the way.
  const attention = meta?.attention ?? null;
  const showAttention = attention != null && (attention.total > 0 || (summary.member_count ?? 0) > 0);
  const showStatusColumn = props.role !== "user";
  const showConfluence =
    Boolean(meta?.confluence_enabled) ||
    rows.some((r) => r.confluence_created != null || r.confluence_updated != null);

  const healthChips = useMemo(
    () => [
      { key: "all", label: "All" },
      { key: "attention", label: "Needs attention" },
      { key: "red", label: "Behind" },
      { key: "yellow", label: "Progressing" },
      { key: "green", label: "On track" },
    ],
    []
  );

  const STICKY_STATUS = "sticky left-0 z-20 w-[96px] min-w-[96px] bg-slate-50";
  const stickyNameLeft = showStatusColumn ? "left-[96px]" : "left-0";

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* Header */}
      <section id="dashboard" className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
              <svg {...ICON_PROPS}>
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
              </svg>
              <span>Engineering throughput</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Performance</h1>
            <p className="max-w-2xl text-sm text-slate-500">
              Assigned work, completion, and quality for your team in the selected period.
            </p>
          </div>
          <div className="flex flex-col gap-2.5 sm:items-end">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50/80 px-3.5 py-1.5 font-mono text-xs font-medium text-slate-800 sm:text-sm">
                <svg {...ICON_PROPS} className="text-indigo-600">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
                {period?.start_date ?? start} → {period?.end_date ?? "today"}
              </span>
              <DataFreshnessChip />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <SyncAgeChip at={resp?.sync?.at ?? null} label={resp?.sync?.label} loading={loading} />
              {updatedAt && (
                <span className="hidden text-slate-400 sm:inline" title="When this page last fetched — not when Jira was synced.">
                  Page loaded {updatedAt}
                </span>
              )}
              <span className="hidden items-center gap-1 text-slate-400 md:inline-flex">
                <svg {...ICON_PROPS} width={12} height={12} className="text-amber-500">
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
                Cached {props.cacheMinutes} min
              </span>
              <div className="mx-0.5 hidden h-4 w-px bg-slate-200 sm:block" />
              <button
                onClick={() => load(true)}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50"
              >
                <svg {...ICON_PROPS} width={13} height={13} className={loading ? "animate-spin" : ""}>
                  <polyline points="23 4 23 10 17 10" />
                  <polyline points="1 20 1 14 7 14" />
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                </svg>
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void exportCsv()}
                disabled={loading || exporting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100"
              >
                <svg {...ICON_PROPS} width={13} height={13}>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                {exporting ? "Exporting…" : "Export CSV"}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Alerts + needs attention */}
      {(props.role === "admin" || props.role === "manager" || (showAttention && attention)) && (
        <section className="group/row grid grid-cols-1 items-stretch gap-4 xl:grid-cols-12">
          {props.role === "admin" || props.role === "manager" ? <AlertsBanner /> : null}
          {showAttention && attention && (
            <AttentionStrip
              attention={attention}
              onFilterRed={() => {
                setHealth("red");
                setPage(1);
              }}
            />
          )}
        </section>
      )}

      {/* Search + filters */}
      <section id="events" className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
          <div className="relative max-w-xl flex-1">
            <svg
              {...ICON_PROPS}
              width={16}
              height={16}
              strokeWidth={2}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              value={draftSearch}
              onChange={(e) => setDraftSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyFilters();
              }}
              placeholder="Search name, tribe, squad… (press Enter or Apply filters)"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/60 py-2 pl-10 pr-3 text-sm text-slate-900 transition-all placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1" role="group" aria-label="Period presets">
              {(["quarter", "month", "30days"] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => applyPreset(p)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs transition-all ${
                    p === "quarter" && start === props.defaultStartDate && !end
                      ? "bg-indigo-600 font-semibold text-white shadow-sm"
                      : "font-medium text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {p === "quarter" ? "Quarter" : p === "month" ? "Month" : "30 days"}
                </button>
              ))}
            </div>
            {props.backfillEnabled && (
              <button
                onClick={runBackfill}
                disabled={backfilling}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/90 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 transition-all hover:bg-amber-100 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100"
              >
                <svg {...ICON_PROPS} width={13} height={13}>
                  <polyline points="23 4 23 10 17 10" />
                  <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                </svg>
                {backfilling ? "Backfilling…" : "Backfill"}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 border-t border-slate-100 pt-3 xl:flex-row xl:items-center">
          {admin ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {healthChips.map((c) => (
                <button
                  key={c.key}
                  onClick={() => {
                    setHealth(c.key);
                    setPage(1);
                  }}
                  className={`rounded-full border px-3 py-1 text-xs transition-all ${
                    health === c.key
                      ? "border-indigo-600 bg-indigo-50 font-semibold text-indigo-700"
                      : "border-slate-200 bg-white font-medium text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          ) : (
            <span />
          )}

          <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
            <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <span className="text-[11px] font-medium text-slate-500">Start</span>
              <input
                type="date"
                value={draftStart}
                onChange={(e) => setDraftStart(e.target.value)}
                className="min-w-0 bg-transparent font-mono text-xs font-medium text-slate-800 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <span className="text-[11px] font-medium text-slate-500">End</span>
              <input
                type="date"
                value={draftEnd}
                min={draftStart}
                onChange={(e) => setDraftEnd(e.target.value)}
                className="min-w-0 bg-transparent font-mono text-xs font-medium text-slate-800 focus:outline-none"
              />
            </label>
            <select
              aria-label="Tribe filter"
              value={draftTribe}
              onChange={(e) => setDraftTribe(e.target.value)}
              className={FIELD}
            >
              <option value="">All tribes</option>
              {(meta?.filter_options.tribes ?? []).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <select
              aria-label="Squad filter"
              value={draftSquad}
              onChange={(e) => setDraftSquad(e.target.value)}
              className={FIELD}
            >
              <option value="">All squads</option>
              {(meta?.filter_options.squads ?? []).map((sq) => (
                <option key={sq} value={sq}>{sq}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={applyFilters}
              className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] ${
                filtersDirty ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"
              }`}
            >
              Apply filters
            </button>
            {filtersDirty && (
              <span className="text-xs font-medium text-amber-600">Changes not applied yet</span>
            )}
          </div>
        </div>

        <div className="flex flex-col justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-500 sm:flex-row sm:items-start">
          <p className="leading-relaxed">
            End date defaults to today. Working days exclude weekends and Indonesian public holidays. A person&apos;s
            expected SP also excludes their recorded leave weekdays (
            <span className="font-medium text-slate-600">Settings → Team Roster → On leave</span>).
          </p>
        </div>
        {(props.role === "admin" || props.role === "manager") && (
          <details className="group/defs rounded-xl border border-slate-200/80 bg-slate-50 p-4 text-sm">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-700">
              <svg {...ICON_PROPS}>
                <circle cx="12" cy="12" r="10" />
                <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              Metric definitions
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-3 text-xs md:grid-cols-2 lg:grid-cols-3">
              {[
                ["Points", "Effective story points: max(delivered SP, estimated SP) per issue."],
                ["Completion %", "Completed points ÷ assigned points."],
                ["Status", "Behind < 70%, Progressing 70–90%, On track ≥ 90% completion."],
                ["Utilisation", "Assigned ÷ expected points (expected is weekly capacity × that person's working days ÷ 5, after holidays and their leave); under < 0.8, over > 1.1."],
                ["Carry-over", "Share of issues spanning more than one sprint."],
                ["Score", "Completed points − defects − 2×bugs (QA/TE: + defects they reported or own)."],
                ["Quality", "QA/TE: name on reporter or owner. Others: assignee or owner."],
              ].map(([t, d]) => (
                <div key={t} className="rounded-lg border border-slate-200/60 bg-white p-3">
                  <span className="mb-0.5 block font-bold text-slate-900">{t}</span>
                  <span className="text-slate-600">{d}</span>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Overview */}
      <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">Overview</h2>
              <span className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                All team
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">{summary.member_count ?? 0}</span> members ·{" "}
              <span className="font-semibold text-slate-700">{period?.working_days ?? 0}</span> working days
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100/70"
              title="Completion and carry-over comparisons can be distorted: recent issues are still maturing."
            >
              <input
                type="checkbox"
                checked={compare}
                onChange={(e) => setCompare(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Compare with previous period
              {compare && cmp && <span className="font-normal text-slate-400">({cmpLabel})</span>}
            </label>
            {admin && hc && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 font-medium text-red-700">
                  <strong className="tabular-nums">{hc.red}</strong> Behind
                </span>
                <span className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 font-medium text-amber-700">
                  <strong className="tabular-nums">{hc.yellow}</strong> Progressing
                </span>
                <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700">
                  <strong className="tabular-nums">{hc.green}</strong> On track
                </span>
              </div>
            )}
          </div>
        </div>
        {compare && (
          <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <strong>Read completion and carry-over comparisons with care.</strong> These figures group issues by the day they were created and use
            each issue&apos;s status today, so a recent period is still maturing: issues created lately have had less time to finish and to go
            through more than one sprint. A recent period can therefore look worse than the one before it only because it is newer. For a fair
            comparison use two periods that both ended a few months ago. Capacity and assigned points are not affected.
          </p>
        )}
        <div className={`grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 ${admin ? "xl:grid-cols-6" : "xl:grid-cols-4"}`}>
          <KpiCard
            label="Team completion"
            tone="bg-emerald-50 text-emerald-600"
            icon={
              <svg {...ICON_PROPS}>
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
            }
          >
            <div className={KPI_VALUE}>{pct(summary.team_completion_rate)}</div>
            <DeltaBadge delta={cmp?.deltas.team_completion_rate} goodWhen="up" format={fmtPct} periodLabel={cmpLabel} />
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-red-400 transition-all duration-300"
                style={{ width: `${Math.min(100, (summary.team_completion_rate ?? 0) * 100)}%` }}
              />
            </div>
            <p className="mt-1.5 text-[11px] tabular-nums text-slate-400">
              {summary.total_completed_point ?? 0} ÷ {summary.total_assigned_point ?? 0} pts
            </p>
          </KpiCard>
          <KpiCard
            label="Completed"
            tone="bg-indigo-50 text-indigo-600"
            icon={
              <svg {...ICON_PROPS}>
                <polyline points="9 11 12 14 22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
            }
          >
            <div className={KPI_VALUE}>{summary.total_completed_point ?? 0}</div>
            <DeltaBadge delta={cmp?.deltas.total_completed_point} goodWhen="up" format={fmtNum} periodLabel={cmpLabel} />
            <p className="text-[11px] text-slate-400">Delivered story points</p>
          </KpiCard>
          <KpiCard
            label="Assigned pts"
            tone="bg-sky-50 text-sky-600"
            icon={
              <svg {...ICON_PROPS}>
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="3" y1="9" x2="21" y2="9" />
                <line x1="9" y1="21" x2="9" y2="9" />
              </svg>
            }
          >
            <div className={KPI_VALUE}>{summary.total_assigned_point ?? 0}</div>
            <DeltaBadge delta={cmp?.deltas.total_assigned_point} goodWhen={null} format={fmtNum} periodLabel={cmpLabel} />
            <p className="text-[11px] text-slate-400">Total committed workload</p>
          </KpiCard>
          <KpiCard
            label="Capacity"
            tone="bg-violet-50 text-violet-600"
            icon={
              <svg {...ICON_PROPS}>
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            }
          >
            <div className={KPI_VALUE}>{summary.total_expected_points ?? 0}</div>
            <DeltaBadge delta={cmp?.deltas.total_expected_points} goodWhen={null} format={fmtNum} periodLabel={cmpLabel} />
            <p className="text-[11px] text-slate-400">Expected points in period</p>
          </KpiCard>
          {admin && (
            <>
              <KpiCard
                label="Avg carry-over"
                tone="bg-amber-50 text-amber-600"
                icon={
                  <svg {...ICON_PROPS}>
                    <polyline points="17 1 21 5 17 9" />
                    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                    <polyline points="7 23 3 19 7 15" />
                    <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                  </svg>
                }
              >
                <div className={KPI_VALUE}>{pct(summary.avg_carry_over_rate)}</div>
                <DeltaBadge delta={cmp?.deltas.avg_carry_over_rate} goodWhen="down" format={fmtPct} periodLabel={cmpLabel} />
                <p className="text-[11px] text-slate-400">Multi-sprint spillover</p>
              </KpiCard>
              <KpiCard
                label="Avg score"
                tone="bg-emerald-50 text-emerald-600"
                icon={
                  <svg {...ICON_PROPS}>
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                  </svg>
                }
              >
                <div className={KPI_VALUE}>{(summary.avg_score ?? 0).toFixed(2)}</div>
                <DeltaBadge delta={cmp?.deltas.avg_score} goodWhen="up" format={fmtNum} periodLabel={cmpLabel} />
                <p className="text-[11px] text-slate-400">Quality-adjusted index</p>
              </KpiCard>
            </>
          )}
        </div>
      </section>

      <Charts
        isAdmin={admin}
        loading={loading}
        healthCounts={hc ?? null}
        squadRollups={resp?.rollups?.squads ?? []}
        workStatus={summary.work_status_breakdown}
        estimationBreakdown={meta?.estimation_breakdown ?? null}
      />

      {/* Team breakdown */}
      <section id="workload" className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div id="people" />
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-bold text-slate-900">Team breakdown</h2>
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 text-xs" role="tablist">
              {(["people", "squads", "tribes"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setGroupView(v)}
                  className={`rounded-lg px-3 py-1.5 capitalize transition-all ${
                    groupView === v
                      ? "bg-slate-900 font-semibold text-white shadow-sm"
                      : "font-medium text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <div className="text-xs text-slate-500">
            {groupView === "people" ? (
              <>
                Sorted by <strong className="font-semibold text-slate-700">{sort}</strong> · people{" "}
                <strong className="font-semibold text-slate-700">{meta?.pagination.from ?? 0}–{meta?.pagination.to ?? 0}</strong> of{" "}
                <strong className="font-semibold text-slate-700">{meta?.pagination.total ?? 0}</strong>
              </>
            ) : (
              <>{(groupView === "squads" ? resp?.rollups?.squads : resp?.rollups?.tribes)?.length ?? 0} {groupView} · click a row to drill in</>
            )}
          </div>
        </div>
        {groupView === "people" && meta?.confluence_warning && (
          <p className="px-6 py-3 text-xs text-amber-700">{meta.confluence_warning}</p>
        )}

        {error && <div className="px-6 py-8 text-sm text-red-600">{error}</div>}

        {!error && groupView !== "people" && (
          <RollupTable
            rows={(groupView === "squads" ? resp?.rollups?.squads : resp?.rollups?.tribes) ?? []}
            dimension={groupView === "squads" ? "squad" : "tribe"}
            isAdmin={admin}
            loading={loading}
            showConfluence={showConfluence}
            onDrill={drillInto}
          />
        )}

        {!error && groupView === "people" && !loading && rows.length === 0 && (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400">
              <svg {...ICON_PROPS} width={20} height={20} strokeWidth={2}>
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </div>
            <p className="text-sm font-semibold text-slate-900">{meta?.message ?? "No data for this period."}</p>
          </div>
        )}

        {groupView === "people" && rows.length > 0 && (
          <div className="relative overflow-x-auto">
            <SortHeaderContext.Provider value={{ sort, sortDir, onToggle: toggleSort }}>
              <table className="w-full border-collapse whitespace-nowrap text-xs sm:text-[13px]">
                <thead className="border-b border-slate-200 bg-slate-50/90 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr className="border-b border-slate-200">
                    {showStatusColumn && (
                      <SortTh col="kpi_state" rowSpan={2} className={`${STICKY_STATUS} px-4 py-2.5 text-left`}>
                        Status
                      </SortTh>
                    )}
                    <SortTh col="name" rowSpan={2} className={`sticky ${stickyNameLeft} z-20 bg-slate-50 px-4 py-2.5 text-left shadow-[6px_0_6px_-6px_rgba(15,23,42,0.12)]`}>
                      Name
                    </SortTh>
                    <SortTh col="role" rowSpan={2} className="px-3 py-2.5 text-left">
                      Role
                    </SortTh>
                    <SortTh col="tribe" rowSpan={2} className="px-3 py-2.5 text-left">
                      Tribe
                    </SortTh>
                    <SortTh col="squad" rowSpan={2} className="px-3 py-2.5 text-left">
                      Squad
                    </SortTh>
                    <SortTh col="total_point" colSpan={2} className="border-l border-slate-200/70 bg-slate-100/70 px-3 py-2 text-center">
                      Total
                    </SortTh>
                    <SortTh col="backlog_point" colSpan={2} className="border-l border-amber-200/50 bg-amber-50/80 px-3 py-2 text-center text-amber-800">
                      To do
                    </SortTh>
                    <SortTh col="in_progress_point" colSpan={2} className="border-l border-sky-200/50 bg-sky-50/80 px-3 py-2 text-center text-sky-800">
                      In progress
                    </SortTh>
                    <SortTh col="completed_point" colSpan={3} className="border-l border-emerald-200/50 bg-emerald-50/80 px-3 py-2 text-center text-emerald-800">
                      Completed
                    </SortTh>
                    {admin && (
                      <SortTh col="utilization_status" rowSpan={2} className="border-l border-slate-200/70 px-3 py-2.5 text-left">
                        Utilisation
                      </SortTh>
                    )}
                    <th
                      colSpan={qualityExpanded ? 4 : 2}
                      className="cursor-pointer select-none border-l border-pink-200/50 bg-pink-50/80 px-3 py-2 text-center font-semibold text-pink-800"
                      onClick={() => setQualityExpanded((v) => !v)}
                      title={qualityExpanded ? "Collapse to Def/Bug totals" : "Expand into AC / non-AC split"}
                    >
                      Quality {qualityExpanded ? "▾" : "▸"}
                    </th>
                    {showConfluence && (
                      <th
                        colSpan={2}
                        className="border-l border-indigo-200/50 bg-indigo-50/80 px-3 py-2 text-center font-semibold text-indigo-800"
                        title="Confluence pages in the selected date range. Updated = pages whose latest edit in range was by this person."
                      >
                        Confluence
                      </th>
                    )}
                    <SortTh
                      col="github_pr_total"
                      rowSpan={2}
                      className="border-l border-slate-200/70 bg-slate-100/70 px-3 py-2.5 text-right"
                      title="Merged GitHub pull requests in the selected date range."
                    >
                      GitHub PR Total
                    </SortTh>
                    <SortTh col="carry_over_rate" rowSpan={2} className="px-3 py-2.5 text-right">
                      Carry-ov.
                    </SortTh>
                    <SortTh col="avg_sprint" rowSpan={2} className="px-3 py-2.5 text-right">
                      Avg SP
                    </SortTh>
                    {admin && (
                      <SortTh col="score" rowSpan={2} className="px-4 py-2.5 text-right">
                        Score
                      </SortTh>
                    )}
                  </tr>
                  <tr className="border-b border-slate-200 text-[10px]">
                    <SortTh col="total_task" className="border-l border-slate-200/70 bg-slate-100/70 px-3 py-1.5 text-right">
                      Tasks
                    </SortTh>
                    <SortTh col="total_point" className="bg-slate-100/70 px-3 py-1.5 text-right">
                      Points
                    </SortTh>
                    <SortTh col="backlog_task" className="border-l border-amber-200/50 bg-amber-50/80 px-3 py-1.5 text-right text-amber-800">
                      Tasks
                    </SortTh>
                    <SortTh col="backlog_point" className="bg-amber-50/80 px-3 py-1.5 text-right text-amber-800">
                      Points
                    </SortTh>
                    <SortTh col="in_progress_task" className="border-l border-sky-200/50 bg-sky-50/80 px-3 py-1.5 text-right text-sky-800">
                      Tasks
                    </SortTh>
                    <SortTh col="in_progress_point" className="bg-sky-50/80 px-3 py-1.5 text-right text-sky-800">
                      Points
                    </SortTh>
                    <SortTh col="completed_task" className="border-l border-emerald-200/50 bg-emerald-50/80 px-3 py-1.5 text-right text-emerald-800">
                      Tasks
                    </SortTh>
                    <SortTh col="completed_point" className="bg-emerald-50/80 px-3 py-1.5 text-right text-emerald-800">
                      Points
                    </SortTh>
                    <SortTh col="completion_rate" className="bg-emerald-50/80 px-3 py-1.5 text-right text-emerald-800">
                      %
                    </SortTh>
                    {qualityExpanded ? (
                      <>
                        <SortTh col="defect_count_ac" className="border-l border-pink-200/50 bg-pink-50/80 px-3 py-1.5 text-right text-pink-800" title="AC-related defects">
                          Def·AC
                        </SortTh>
                        <SortTh
                          col="defect_count_non_ac"
                          className="bg-pink-50/80 px-3 py-1.5 text-right text-pink-800"
                          title="Non-AC-related defects, including unlabelled"
                        >
                          Def·Non-AC
                        </SortTh>
                        <SortTh col="bug_count_ac" className="bg-pink-50/80 px-3 py-1.5 text-right text-pink-800" title="AC-related bugs">
                          Bug·AC
                        </SortTh>
                        <SortTh
                          col="bug_count_non_ac"
                          className="bg-pink-50/80 px-3 py-1.5 text-right text-pink-800"
                          title="Non-AC-related bugs, including unlabelled"
                        >
                          Bug·Non-AC
                        </SortTh>
                      </>
                    ) : (
                      <>
                        <SortTh col="defect_count" className="border-l border-pink-200/50 bg-pink-50/80 px-3 py-1.5 text-right text-pink-800">
                          Def
                        </SortTh>
                        <SortTh col="bug_count" className="bg-pink-50/80 px-3 py-1.5 text-right text-pink-800">
                          Bug
                        </SortTh>
                      </>
                    )}
                    {showConfluence && (
                      <>
                        <SortTh col="confluence_created" className="border-l border-indigo-200/50 bg-indigo-50/80 px-3 py-1.5 text-right text-indigo-800">
                          Created
                        </SortTh>
                        <SortTh
                          col="confluence_updated"
                          className="bg-indigo-50/80 px-3 py-1.5 text-right text-indigo-800"
                          title="Pages last updated in this range by this person (current last updater)."
                        >
                          Updated
                        </SortTh>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className={`divide-y divide-slate-100 bg-white ${loading ? "opacity-50" : ""}`}>
                  {rows.map((r) => (
                    <tr key={r.user_id} className="group transition-colors hover:bg-indigo-50/30">
                      {showStatusColumn && (
                        <td className="sticky left-0 z-10 w-[96px] min-w-[96px] bg-white px-4 py-2.5 group-hover:bg-slate-50">
                          {props.showKpiStatus && r.kpi_state ? (
                            <span className={`inline-flex flex-col items-center rounded-lg border px-2 py-0.5 text-[10px] font-bold leading-tight ${KPI_BADGE[r.kpi_state]}`}>
                              <span className="font-mono text-xs tabular-nums">{pct(r.completion_rate)}</span>
                              <span className="text-[9px] uppercase tracking-wider">{KPI_LABEL[r.kpi_state]}</span>
                            </span>
                          ) : (
                            <span className="font-mono text-xs text-slate-500">{pct(r.completion_rate)}</span>
                          )}
                        </td>
                      )}
                      <td className={`sticky ${stickyNameLeft} z-10 bg-white px-4 py-2.5 shadow-[6px_0_6px_-6px_rgba(15,23,42,0.12)] group-hover:bg-slate-50`}>
                        <Link href={`/users/${r.user_id}/performance`} className="group/link flex items-center gap-2.5">
                          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-bold text-slate-600 transition-colors group-hover/link:bg-indigo-100 group-hover/link:text-indigo-700">
                            {initials(r.name)}
                          </span>
                          <span className="max-w-[155px] truncate font-semibold text-slate-900 transition-colors group-hover/link:text-indigo-600">
                            {r.name}
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-500">{r.role ?? "—"}</td>
                      <td className="px-3 py-2.5 text-slate-600">{r.tribe ?? "—"}</td>
                      <td className="px-3 py-2.5 text-slate-600">{r.squad ?? "—"}</td>
                      <td className="border-l border-slate-100 bg-slate-50/40 px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.total_task}</td>
                      <td className="bg-slate-50/40 px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">{r.total_point}</td>
                      <td className="border-l border-amber-100/50 bg-amber-50/30 px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.backlog_task}</td>
                      <td className="bg-amber-50/30 px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.backlog_point}</td>
                      <td className="border-l border-sky-100/50 bg-sky-50/30 px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.in_progress_task}</td>
                      <td className="bg-sky-50/30 px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.in_progress_point}</td>
                      <td className="border-l border-emerald-100/50 bg-emerald-50/30 px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">{r.completed_task}</td>
                      <td className="bg-emerald-50/30 px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-emerald-800">{r.completed_point}</td>
                      <td className="bg-emerald-50/30 px-3 py-2.5 text-right font-mono tabular-nums">
                        <span className="font-semibold text-slate-800">{pct(r.completion_rate)}</span>
                        <div className="ml-auto mt-1 h-1 w-11 overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={`h-full ${r.kpi_state === "green" ? "bg-emerald-500" : r.kpi_state === "yellow" ? "bg-amber-500" : "bg-red-400"}`}
                            style={{ width: `${Math.min(100, r.completion_rate * 100)}%` }}
                          />
                        </div>
                      </td>
                      {admin && (
                        <td className="border-l border-slate-100 px-3 py-2.5">
                          {r.utilization_status === "UNDER_UTILIZED" && (
                            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-700">Under utilised</span>
                          )}
                          {r.utilization_status === "AS_EXPECTED" && (
                            <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">As expected</span>
                          )}
                          {r.utilization_status === "OVER_UTILIZED" && (
                            <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-[11px] font-medium text-red-700">Over utilised</span>
                          )}
                          {r.utilization_status === "UNKNOWN" && <span className="text-slate-400">—</span>}
                        </td>
                      )}
                      {qualityExpanded ? (
                        <>
                          <td className="border-l border-pink-100/50 bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.defect_count_ac ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "defect", ac: "ac", userId: r.user_id, name: r.name })}
                            />
                          </td>
                          <td className="bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.defect_count_non_ac ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "defect", ac: "non_ac", userId: r.user_id, name: r.name })}
                            />
                          </td>
                          <td className="bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.bug_count_ac ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "bug", ac: "ac", userId: r.user_id, name: r.name })}
                            />
                          </td>
                          <td className="bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.bug_count_non_ac ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "bug", ac: "non_ac", userId: r.user_id, name: r.name })}
                            />
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="border-l border-pink-100/50 bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.defect_count ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "defect", userId: r.user_id, name: r.name })}
                            />
                          </td>
                          <td className="bg-pink-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.bug_count ?? 0}
                              onClick={() => setDrill({ type: "quality", kind: "bug", userId: r.user_id, name: r.name })}
                            />
                          </td>
                        </>
                      )}
                      {showConfluence && (
                        <>
                          <td className="border-l border-indigo-100/50 bg-indigo-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.confluence_created ?? 0}
                              onClick={() => setDrill({ type: "confluence", kind: "created", userId: r.user_id, name: r.name })}
                            />
                          </td>
                          <td className="bg-indigo-50/30 px-3 py-2.5 text-right text-slate-600">
                            <DrillNumber
                              value={r.confluence_updated ?? 0}
                              onClick={() => setDrill({ type: "confluence", kind: "updated", userId: r.user_id, name: r.name })}
                            />
                          </td>
                        </>
                      )}
                      <td className="border-l border-slate-100 bg-slate-50/40 px-3 py-2.5 text-right font-mono font-medium tabular-nums text-slate-800">
                        {r.github_pr_total ?? 0}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{pct(r.carry_over_rate)}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.avg_sprint ?? 0}</td>
                      {admin && (
                        <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">{(r.score ?? 0).toFixed(2)}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </SortHeaderContext.Provider>
          </div>
        )}

        {groupView === "people" && (meta?.pagination.last_page ?? 1) > 1 && (
          <div className="flex items-center justify-between border-t border-slate-100 px-6 py-3 text-sm">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"
            >
              ← Previous
            </button>
            <span className="text-xs text-slate-500">
              Page {meta?.pagination.current_page} of {meta?.pagination.last_page}
            </span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={page >= (meta?.pagination.last_page ?? 1) || loading}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"
            >
              Next →
            </button>
          </div>
        )}

        {canViewPeopleTrendline(props.role) && !error && (
          <PeopleTrendline query={trendlineQuery} view={groupView} />
        )}
      </section>

      {drill && (
        <TeamDrillDownModal
          target={drill}
          startDate={start}
          endDate={end}
          onClose={() => setDrill(null)}
        />
      )}
    </div>
  );
}
