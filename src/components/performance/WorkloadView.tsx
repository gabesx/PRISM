"use client";

import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { todayStr } from "@/lib/performance/dates";
import { WorkloadScheduleCards } from "@/components/performance/WorkloadScheduleCards";
import type { SchedulePayload } from "@/lib/performance/workloadSchedule";

type Props = { defaultStartDate: string; isAdmin: boolean };

type UtilStatus = "UNDER_UTILIZED" | "AS_EXPECTED" | "OVER_UTILIZED" | "UNKNOWN" | null;

type Cell = { squad: string; project: string; points: number; issueCount: number };
type Person = {
  userId: number;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  githubLogin: string | null;
  squad: string;
  primaryProject: string | null;
  utilizationStatus: UtilStatus;
  utilizationRatio: number | null;
  expectedPoints: number;
  completedPoint: number;
  wipIssues: number;
  wipSp: number;
  totalSp: number;
};

type ApiResponse = {
  success: boolean;
  message?: string;
  period?: { start_date: string; end_date: string; working_days: number };
  lock?: { squad: string | null; project: string | null };
  stats?: {
    people_over: number | null;
    people_under: number | null;
    people_on_track: number | null;
    avg_utilization_pct: number | null;
    wip_sp: number;
    wip_issues: number;
  };
  matrix?: { squads: string[]; projects: string[]; cells: Cell[] };
  charts?: {
    by_squad: { squad: string; expected: number; completed: number; wip: number }[];
    by_project: { project: string; completed: number; wip: number }[];
  };
  people?: Person[];
  filter_options?: { squads: string[]; projects: string[] };
  meta?: { empty_reason: string | null };
  schedule?: SchedulePayload;
};

type Bucket = "all" | "over" | "under" | "on_track" | "wip";

const MIX_SEGMENTS: { key: "over" | "on_track" | "under"; label: string; c: string }[] = [
  { key: "over", label: "Over", c: "#f87171" },
  { key: "on_track", label: "On track", c: "#34d399" },
  { key: "under", label: "Under", c: "#fbbf24" },
];

/** A closed-by-default dropdown, same footprint as a native `<select>`, whose
 *  panel holds checkboxes instead of radio-like single options — the Squad
 *  and Project filters need "OR within this list" multi-select, not one
 *  choice. Empty selection means "All", same convention used elsewhere. */
function LockDropdown({
  label,
  options,
  selected,
  onChange,
  allLabel,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  allLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerId = useId();
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);

  const triggerText =
    selected.length === 0
      ? allLabel
      : selected.length <= 2
        ? selected.join(", ")
        : `${selected.length} selected`;

  return (
    <div ref={rootRef} className="relative">
      <label htmlFor={triggerId} className="block text-sm font-medium text-slate-700 mb-1">{label}</label>
      <button
        id={triggerId}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
          open ? "border-indigo-400" : "border-slate-300 hover:border-slate-400"
        }`}
      >
        <span className={`truncate ${selected.length === 0 ? "text-slate-500" : "text-slate-900"}`}>
          {triggerText}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <div id={panelId} role="group" aria-label={label} className="absolute z-20 mt-1 w-full min-w-[14rem] rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
          {options.length === 0 ? (
            <p className="px-1 py-1 text-xs text-slate-400">None synced yet.</p>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between px-1 text-xs">
                <button
                  type="button"
                  onClick={() => onChange(options)}
                  disabled={selected.length === options.length}
                  className="text-indigo-600 hover:underline disabled:text-slate-300 disabled:no-underline"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => onChange([])}
                  disabled={selected.length === 0}
                  className="text-slate-500 hover:text-slate-700 hover:underline disabled:text-slate-300 disabled:no-underline"
                >
                  Clear
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto">
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                  {options.map((opt) => {
                    const checked = selected.includes(opt);
                    return (
                      <label
                        key={opt}
                        className={`flex min-w-0 items-center gap-2 rounded px-1 py-1 text-sm ${
                          checked ? "bg-indigo-50 text-indigo-800" : "text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggle(opt)}
                          className="h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span className="truncate">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Squad/project lock params are comma-separated for multi-select; "" → []. */
function parseLockParam(raw: string | null): string[] {
  return (raw ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Set equality, order-independent — used to detect unapplied filter changes. */
function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

const NEEDS_CONVERSATION_HINT =
  "Over-utilized (working more than expected for their days in range), or carrying 4+ in-progress issues at once.";

/** Which of the two "needs a conversation" criteria a person actually tripped
 *  — a row can be flagged for either reason, or both. */
function conversationReasons(p: Person): { label: string; tone: string }[] {
  const reasons: { label: string; tone: string }[] = [];
  if (p.utilizationStatus === "OVER_UTILIZED") {
    const pct = p.utilizationRatio != null ? ` · ${Math.round(p.utilizationRatio * 100)}%` : "";
    reasons.push({ label: `Over-utilized${pct}`, tone: "bg-red-50 text-red-700 ring-red-200" });
  }
  if (p.wipIssues >= 4) {
    reasons.push({ label: `${p.wipIssues} in progress at once`, tone: "bg-amber-50 text-amber-700 ring-amber-200" });
  }
  return reasons;
}
type Slice = "squad" | "project";
type SortCol = "name" | "squad" | "primaryProject" | "util" | "done" | "totalSp" | "wipIssues" | "wipSp";
// Numeric columns default to highest-first; text columns to A→Z.
const NUMERIC_SORT_COLS: SortCol[] = ["util", "done", "totalSp", "wipIssues", "wipSp"];
type Preset = "quarter" | "month" | "30days" | "2weeks" | "7days";

const PRESET_LABELS: Record<Preset, string> = {
  quarter: "Quarter",
  month: "Month",
  "30days": "30 days",
  "2weeks": "2 weeks",
  "7days": "7 days",
};

const EMPTY_MESSAGE: Record<string, string> = {
  stale_local_data: "Your range starts after the newest synced task. Try widening the date range.",
  no_jira_users: "No Jira users in the reporting tables yet — run a sync/backfill.",
  scope_empty: "Your visibility scope matches nobody. Ask an admin to fix your visibility settings.",
  scope_no_match: "Your visibility scope matches no current users — check squad/tribe mappings.",
  no_issues_in_period: "No issues in this period. Try widening the date range.",
  no_activity: "No activity found for this period. Try widening the date range.",
};

const BAR_COLORS = { expected: "#94a3b8", completed: "#34d399", wip: "#fbbf24" } as const;

// Grouped vertical bar chart (inline SVG — no chart library, mirrors Charts.tsx).
function GroupedBars({
  categories,
  series,
}: {
  categories: string[];
  series: { name: string; color: string; data: number[] }[];
}) {
  const max = Math.max(1, ...series.flatMap((s) => s.data));
  const W = 640;
  const H = 220;
  const padB = 28;
  const padT = 8;
  const plotH = H - padB - padT;
  const groupW = W / Math.max(1, categories.length);
  const barGap = 4;
  const barW = (groupW - barGap * (series.length + 1)) / series.length;

  return (
    <div className="w-full overflow-x-auto">
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Story points" className="min-w-[420px]">
        <line x1={0} y1={padT + plotH} x2={W} y2={padT + plotH} stroke="#e2e8f0" />
        {categories.map((cat, ci) => {
          const gx = ci * groupW;
          return (
            <g key={cat}>
              {series.map((s, si) => {
                const v = s.data[ci] ?? 0;
                const h = (v / max) * plotH;
                const x = gx + barGap + si * (barW + barGap);
                const y = padT + plotH - h;
                return (
                  <g key={s.name}>
                    <rect x={x} y={y} width={Math.max(0, barW)} height={h} rx={2} fill={s.color}>
                      <title>{`${cat} · ${s.name}: ${v}`}</title>
                    </rect>
                    {v > 0 && (
                      <text x={x + barW / 2} y={y - 2} textAnchor="middle" fontSize="9" fill="#334155">
                        {v}
                      </text>
                    )}
                  </g>
                );
              })}
              <text x={gx + groupW / 2} y={H - 10} textAnchor="middle" fontSize="10" fill="#64748b">
                {cat.length > 12 ? `${cat.slice(0, 11)}…` : cat}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function WorkloadView({ defaultStartDate, isAdmin }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Applied filters drive the fetch + URL. Drafts are bound to the inputs and
  // only take effect on "Apply filters" (or a preset / grid-cell click, which
  // are deliberate single actions and commit immediately).
  const urlStart = searchParams.get("start_date") || defaultStartDate;
  const urlEnd = searchParams.get("end_date") || "";
  const urlSquad = parseLockParam(searchParams.get("squad"));
  const urlProject = parseLockParam(searchParams.get("project"));
  const [start, setStart] = useState(urlStart);
  const [end, setEnd] = useState(urlEnd);
  const [squadLock, setSquadLock] = useState<string[]>(urlSquad);
  const [projectLock, setProjectLock] = useState<string[]>(urlProject);
  const [draftStart, setDraftStart] = useState(urlStart);
  const [draftEnd, setDraftEnd] = useState(urlEnd);
  const [draftSquad, setDraftSquad] = useState<string[]>(urlSquad);
  const [draftProject, setDraftProject] = useState<string[]>(urlProject);
  const [slice, setSlice] = useState<Slice>("squad");
  const [bucket, setBucket] = useState<Bucket>("all");
  const [sort, setSort] = useState<{ col: SortCol; dir: "asc" | "desc" }>({ col: "name", dir: "asc" });
  const [query, setQuery] = useState("");
  const [unmappedOnly, setUnmappedOnly] = useState(false);
  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Write the current range + lock to the URL (router.replace so Back works).
  const syncUrl = useCallback(
    (next: { start: string; end: string; squad: string[]; project: string[] }) => {
      const params = new URLSearchParams();
      params.set("start_date", next.start);
      if (next.end) params.set("end_date", next.end);
      if (next.squad.length) params.set("squad", next.squad.join(","));
      if (next.project.length) params.set("project", next.project.join(","));
      router.replace(`${pathname}?${params}`, { scroll: false });
    },
    [router, pathname]
  );

  // Commit a full filter set: applied state + drafts + URL all move together.
  const commit = useCallback(
    (next: { start: string; end: string; squad: string[]; project: string[] }) => {
      setStart(next.start);
      setEnd(next.end);
      setSquadLock(next.squad);
      setProjectLock(next.project);
      setDraftStart(next.start);
      setDraftEnd(next.end);
      setDraftSquad(next.squad);
      setDraftProject(next.project);
      syncUrl(next);
    },
    [syncUrl]
  );

  const filtersDirty =
    draftStart !== start ||
    draftEnd !== end ||
    !sameSet(draftSquad, squadLock) ||
    !sameSet(draftProject, projectLock);

  function applyFilters() {
    commit({ start: draftStart, end: draftEnd, squad: draftSquad, project: draftProject });
  }

  // Grid-cell click drills straight into a single squad × project lock.
  function lockCell(squad: string, project: string) {
    commit({ start, end, squad: [squad], project: [project] });
  }

  function presetStart(preset: Preset): string {
    if (preset === "quarter") return defaultStartDate;
    if (preset === "month") return `${todayStr().slice(0, 7)}-01`;
    const days = preset === "30days" ? 30 : preset === "2weeks" ? 14 : 7;
    // Count back from the app-timezone "today" (shared helper, not the UTC date).
    const d = new Date(`${todayStr()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  }

  function applyPreset(preset: Preset) {
    commit({ start: presetStart(preset), end: "", squad: squadLock, project: projectLock });
  }

  const load = useCallback(
    async (refresh = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ start_date: start });
      if (end) params.set("end_date", end);
      if (squadLock.length) params.set("squad", squadLock.join(","));
      if (projectLock.length) params.set("project", projectLock.join(","));
      if (refresh) params.set("refresh", "true");
      try {
        const res = await fetch(`/api/performance/workload?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data: ApiResponse = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load workload data.");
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
    [start, end, squadLock, projectLock]
  );

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, start]);

  const matrix = resp?.matrix;
  const people = useMemo(() => resp?.people ?? [], [resp]);
  const squadByUserId = useMemo(
    () => new Map(people.map((p) => [p.userId, p.squad])),
    [people]
  );
  const stats = resp?.stats;
  const period = resp?.period;
  const options = resp?.filter_options;
  // The single-cell drill-down view only makes sense for exactly one squad
  // and one project — multi-select falls back to the chart view instead.
  const bothLocked = squadLock.length === 1 && projectLock.length === 1;
  const emptyReason = resp?.meta?.empty_reason ?? null;

  const lockLabel =
    squadLock.length === 0 && projectLock.length === 0
      ? "All squads · all projects"
      : [
          squadLock.length ? squadLock.join(", ") : "All squads",
          projectLock.length ? projectLock.join(", ") : "all projects",
        ].join(" · ");

  // People utilization mix (admin) + "needs a conversation" (over or high WIP).
  const needsConversation = useMemo(
    () => people.filter((p) => p.utilizationStatus === "OVER_UTILIZED" || p.wipIssues >= 4),
    [people]
  );

  const bucketRows = useMemo(() => {
    if (bucket === "over") return people.filter((p) => p.utilizationStatus === "OVER_UTILIZED");
    if (bucket === "under") return people.filter((p) => p.utilizationStatus === "UNDER_UTILIZED");
    if (bucket === "on_track") return people.filter((p) => p.utilizationStatus === "AS_EXPECTED");
    if (bucket === "wip") return people.filter((p) => p.wipIssues >= 4);
    return people;
  }, [people, bucket]);

  // Per-squad breakdown for the utilization mix card — same 3 buckets as the
  // org-wide bar above it, just grouped by squad so a lead can see *where*
  // the imbalance sits instead of only the aggregate count.
  const utilizationBySquad = useMemo(() => {
    const bySquad = new Map<string, { over: number; onTrack: number; under: number; total: number }>();
    for (const p of people) {
      const acc = bySquad.get(p.squad) ?? { over: 0, onTrack: 0, under: 0, total: 0 };
      if (p.utilizationStatus === "OVER_UTILIZED") acc.over += 1;
      else if (p.utilizationStatus === "UNDER_UTILIZED") acc.under += 1;
      else if (p.utilizationStatus === "AS_EXPECTED") acc.onTrack += 1;
      acc.total += 1;
      bySquad.set(p.squad, acc);
    }
    return [...bySquad.entries()]
      .map(([squad, v]) => ({ squad, ...v }))
      .sort((a, b) => b.total - a.total || a.squad.localeCompare(b.squad));
  }, [people]);

  const unmappedCount = useMemo(() => bucketRows.filter((p) => !p.githubLogin).length, [bucketRows]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bucketRows.filter((p) => {
      if (unmappedOnly && p.githubLogin) return false;
      if (!q) return true;
      return [p.name, p.role, p.level, p.tribe, p.squad, p.primaryProject, p.githubLogin]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [bucketRows, query, unmappedOnly]);

  // Click a header to sort by that column; click again to flip direction.
  function toggleSort(col: SortCol) {
    setSort((prev) =>
      prev.col === col
        ? { col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { col, dir: NUMERIC_SORT_COLS.includes(col) ? "desc" : "asc" }
    );
  }

  const sortedRows = useMemo(() => {
    const valueOf = (p: Person, col: SortCol): number | string => {
      switch (col) {
        case "squad":
          return p.squad.toLowerCase();
        case "primaryProject":
          return (p.primaryProject ?? "").toLowerCase();
        case "util":
          return p.utilizationRatio ?? -Infinity;
        case "done":
          return p.completedPoint;
        case "totalSp":
          return p.totalSp;
        case "wipIssues":
          return p.wipIssues;
        case "wipSp":
          return p.wipSp;
        default:
          return p.name.toLowerCase();
      }
    };
    return [...filteredRows].sort((a, b) => {
      const av = valueOf(a, sort.col);
      const bv = valueOf(b, sort.col);
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [filteredRows, sort]);

  // Chart series come issue-exact from the API (completed is split by real
  // project key, not approximated by each person's primary project).
  const squadSeries = useMemo(() => {
    const rows = resp?.charts?.by_squad ?? [];
    if (rows.length === 0) return null;
    return {
      categories: rows.map((r) => r.squad),
      series: [
        { name: "Expected", color: BAR_COLORS.expected, data: rows.map((r) => r.expected) },
        { name: "Completed", color: BAR_COLORS.completed, data: rows.map((r) => r.completed) },
        { name: "In progress", color: BAR_COLORS.wip, data: rows.map((r) => r.wip) },
      ],
    };
  }, [resp]);

  const projectSeries = useMemo(() => {
    const rows = resp?.charts?.by_project ?? [];
    if (rows.length === 0) return null;
    return {
      categories: rows.map((r) => r.project),
      series: [
        { name: "Completed", color: BAR_COLORS.completed, data: rows.map((r) => r.completed) },
        { name: "In progress", color: BAR_COLORS.wip, data: rows.map((r) => r.wip) },
      ],
    };
  }, [resp]);

  const cellAt = (squad: string, project: string) =>
    matrix?.cells.find((c) => c.squad === squad && c.project === project) ?? null;

  const sortableTh = (col: SortCol, label: string, align: "left" | "right", pad = "px-3") => (
    <th
      scope="col"
      aria-sort={sort.col === col ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${pad} py-2 font-semibold ${align === "right" ? "text-right" : "text-left"}`}
    >
      <button
        type="button"
        onClick={() => toggleSort(col)}
        className={`inline-flex items-center gap-1 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded ${
          align === "right" ? "flex-row-reverse" : ""
        } ${sort.col === col ? "text-slate-700" : ""}`}
        aria-label={`Sort by ${label}`}
      >
        {label}
        <span className="text-[9px] text-slate-400">
          {sort.col === col ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );

  return (
    <div className="max-w-[1280px] mx-auto px-4 py-4 space-y-4">
      {/* Header */}
      <div className="bg-white rounded-xl shadow-sm px-6 py-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs text-slate-500 mb-1">Engineering capacity</div>
          <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Squad Workload</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Jira issue load — who is over capacity, and how that work sits across squads and Jira
            projects. Same date range and classification rules as Team Performance. GitHub stays on
            Dashboard.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700">
            📅 {period?.start_date ?? start} → {period?.end_date ?? "today"}
          </span>
          <button
            type="button"
            onClick={() => load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-full border border-slate-300 px-3 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            ⟳ Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl shadow-sm px-6 py-5 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 items-end">
          <LockDropdown
            label="Squad"
            options={options?.squads ?? []}
            selected={draftSquad}
            onChange={setDraftSquad}
            allLabel="All squads"
          />
          <LockDropdown
            label="Jira project"
            options={options?.projects ?? []}
            selected={draftProject}
            onChange={setDraftProject}
            allLabel="All projects"
          />
          <div>
            <label htmlFor="workload-start" className="block text-sm font-medium text-slate-700 mb-1">Start</label>
            <input
              id="workload-start"
              type="date"
              value={draftStart}
              max={draftEnd || todayStr()}
              onChange={(e) => setDraftStart(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
          <div>
            <label htmlFor="workload-end" className="block text-sm font-medium text-slate-700 mb-1">
              End <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              id="workload-end"
              type="date"
              value={draftEnd}
              min={draftStart}
              max={todayStr()}
              onChange={(e) => setDraftEnd(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500">Quick range:</span>
          <div className="inline-flex flex-wrap rounded-full border border-slate-200 p-0.5">
            {(["quarter", "month", "30days", "2weeks", "7days"] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={!end && start === presetStart(p)}
                onClick={() => applyPreset(p)}
                className={`rounded-full px-4 py-1.5 text-sm font-medium ${
                  !end && start === presetStart(p)
                    ? "bg-indigo-600 text-white"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                {PRESET_LABELS[p]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={applyFilters}
            disabled={loading || !filtersDirty}
            className={`rounded-lg px-5 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-60 ${
              filtersDirty ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"
            }`}
          >
            Apply filters
          </button>
          {filtersDirty && (
            <span role="status" className="text-xs font-medium text-amber-600">Filter changes not applied yet</span>
          )}
          <p className="text-xs text-slate-500">
            Locked to <span className="font-medium text-slate-700">{lockLabel}</span>
          </p>
        </div>
        <p className="text-xs text-slate-400">
          Ticking multiple squads or projects is OR within that list; squad and project combine as AND.
          Leaving a list empty means “All”, not a required pick.
        </p>
        {projectLock.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <span className="font-semibold">Utilization stays person-level.</span> Locking a project
            filters issues by Jira project key. Expected SP and over/under still describe the person
            (working days), not a share of the project. Leave days reduce that person, not the project.
          </div>
        )}
      </div>

      <div role="status" className="sr-only">{loading ? "Loading workload…" : ""}</div>

      {error && (
        <div role="alert" className="bg-white rounded-xl shadow-sm px-6 py-8 text-sm text-red-600">
          {error}
        </div>
      )}

      {!error && emptyReason && (
        <div className="bg-white rounded-xl shadow-sm px-6 py-12 text-center text-sm text-slate-500">
          {EMPTY_MESSAGE[emptyReason] ?? "No data for this period."}
        </div>
      )}

      {!error && !emptyReason && (
        <>
          {/* Stats tiles */}
          <div className={`grid gap-3 ${isAdmin ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2"}`}>
            {isAdmin && (
              <>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-2xl font-bold text-red-600">{stats?.people_over ?? 0}</div>
                  <div className="text-xs text-slate-500 mt-1">People over capacity</div>
                </div>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-2xl font-bold text-amber-600">{stats?.people_under ?? 0}</div>
                  <div className="text-xs text-slate-500 mt-1">People under capacity</div>
                </div>
                <div className="bg-white rounded-xl shadow-sm p-4">
                  <div className="text-2xl font-bold text-slate-900">
                    {stats?.avg_utilization_pct == null ? "—" : `${stats.avg_utilization_pct}%`}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">Avg utilization (people)</div>
                </div>
              </>
            )}
            <div className="bg-white rounded-xl shadow-sm p-4">
              <div className="text-2xl font-bold text-slate-900">{stats?.wip_sp ?? 0} SP</div>
              <div className="text-xs text-slate-500 mt-1">{stats?.wip_issues ?? 0} Jira issues in progress</div>
            </div>
          </div>

          {/* Chart / locked cell summary */}
          {bothLocked ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-6 py-5">
              <div className="text-sm font-semibold text-emerald-800">
                Cell {squadLock[0]} × {projectLock[0]}
              </div>
              <div className="text-sm text-emerald-700 mt-1">
                {stats?.wip_sp ?? 0} in-progress SP · {stats?.wip_issues ?? 0} Jira issues · {people.length}{" "}
                {people.length === 1 ? "person" : "people"} in this lock. Chart is skipped while locked
                to a single squad and project — the grid cell is the view.
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-xl shadow-sm px-6 py-5">
              <div className="flex items-center gap-2 mb-4">
                {(["squad", "project"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={slice === s}
                    onClick={() => setSlice(s)}
                    className={`rounded-full border px-3 py-1 text-sm ${
                      slice === s
                        ? "border-indigo-500 bg-indigo-50 text-indigo-700 font-medium"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    By {s}
                  </button>
                ))}
              </div>
              {slice === "squad" && squadSeries ? (
                <>
                  <h3 className="text-xs font-semibold text-slate-700 mb-1">Story points by squad</h3>
                  <p className="text-xs text-slate-500 mb-2">
                    Expected and completed are summed per person, from each person&rsquo;s own working
                    days and finished issues. WIP is in-progress story points by assignee squad.
                  </p>
                  <GroupedBars categories={squadSeries.categories} series={squadSeries.series} />
                </>
              ) : projectSeries ? (
                <>
                  <h3 className="text-xs font-semibold text-slate-700 mb-1">Story points by Jira project</h3>
                  <p className="text-xs text-slate-500 mb-2">
                    Completed and WIP are counted per issue by its Jira project key, so one person&rsquo;s
                    work can split across projects. Totals can differ from the squad view, which sums
                    per person.
                  </p>
                  <GroupedBars categories={projectSeries.categories} series={projectSeries.series} />
                </>
              ) : null}
            </div>
          )}

          {/* WIP grid */}
          <div className="bg-white rounded-xl shadow-sm px-6 py-5">
            <h2 className="font-semibold text-slate-900">WIP story points · squad × Jira project</h2>
            <p className="text-xs text-slate-500 mt-0.5 mb-3">
              Click a cell to lock both filters to that single squad and project. A filter hides other
              rows/columns; empty cells still show 0 so the lock is visible.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm whitespace-nowrap">
                <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                  <tr className="border-b border-slate-100">
                    <th className="px-3 py-2 text-left font-semibold">Squad</th>
                    {(matrix?.projects ?? []).map((p) => (
                      <th key={p} className="px-3 py-2 text-right font-semibold">{p}</th>
                    ))}
                    <th className="px-3 py-2 text-right font-semibold">Row total</th>
                  </tr>
                </thead>
                <tbody className={loading ? "opacity-50" : ""}>
                  {(matrix?.squads ?? []).map((sq) => {
                    const vals = (matrix?.projects ?? []).map((p) => cellAt(sq, p)?.points ?? 0);
                    const total = vals.reduce((s, n) => s + n, 0);
                    return (
                      <tr key={sq} className="border-b border-slate-50">
                        <td className="px-3 py-2.5 font-medium text-slate-700">{sq}</td>
                        {(matrix?.projects ?? []).map((p, i) => (
                          <td key={p} className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => lockCell(sq, p)}
                              aria-label={`Lock ${sq} × ${p}: ${vals[i]} story points in progress`}
                              className={`tabular-nums rounded px-1.5 py-0.5 hover:bg-indigo-50 hover:text-indigo-700 ${
                                vals[i] > 0 ? "font-semibold text-slate-800" : "text-slate-300"
                              }`}
                              title={`Lock ${sq} × ${p}`}
                            >
                              {vals[i]}
                            </button>
                          </td>
                        ))}
                        <td className="px-3 py-2.5 text-right font-semibold text-slate-900 tabular-nums">
                          {Math.round(total * 100) / 100}
                        </td>
                      </tr>
                    );
                  })}
                  {(matrix?.squads.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={(matrix?.projects.length ?? 0) + 2} className="px-3 py-8 text-center text-slate-400">
                        No in-progress work in this lock.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {resp?.schedule ? (
            <WorkloadScheduleCards
              schedule={resp.schedule}
              rangeStart={period?.start_date ?? start}
              rangeEnd={period?.end_date ?? (end || start)}
              loading={loading}
              squadByUserId={squadByUserId}
            />
          ) : null}

          {/* Utilization mix + needs a conversation */}
          {(isAdmin || needsConversation.length > 0) && (
            <div className={`grid gap-4 ${needsConversation.length > 0 && isAdmin ? "lg:grid-cols-2" : "grid-cols-1"}`}>
              {isAdmin && people.length > 0 && (
                <div className="bg-white rounded-xl shadow-sm px-6 py-5">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-semibold text-slate-700">People utilization mix</h3>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">admin</span>
                  </div>
                  <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-100">
                    {MIX_SEGMENTS.map((seg) => {
                      const v =
                        seg.key === "over"
                          ? (stats?.people_over ?? 0)
                          : seg.key === "under"
                            ? (stats?.people_under ?? 0)
                            : (stats?.people_on_track ?? 0);
                      const total = Math.max(1, people.length);
                      const pct = Math.round((v / total) * 100);
                      return v > 0 ? (
                        <button
                          type="button"
                          key={seg.key}
                          onClick={() => setBucket((b) => (b === seg.key ? "all" : seg.key))}
                          style={{ width: `${pct}%`, background: seg.c }}
                          title={`${seg.label}: ${v} (${pct}%) — click to filter People below`}
                          aria-label={`${seg.label}: ${v} (${pct}%) — filter People below`}
                          aria-pressed={bucket === seg.key}
                          className={bucket === seg.key ? "ring-2 ring-inset ring-slate-900/50" : ""}
                        />
                      ) : null;
                    })}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
                    {MIX_SEGMENTS.map((seg) => {
                      const v =
                        seg.key === "over"
                          ? (stats?.people_over ?? 0)
                          : seg.key === "under"
                            ? (stats?.people_under ?? 0)
                            : (stats?.people_on_track ?? 0);
                      return (
                        <button
                          type="button"
                          key={seg.key}
                          onClick={() => setBucket((b) => (b === seg.key ? "all" : seg.key))}
                          aria-pressed={bucket === seg.key}
                          className={`-mx-1 inline-flex items-center gap-1.5 rounded px-1 ${
                            bucket === seg.key ? "bg-slate-100" : "hover:bg-slate-50"
                          }`}
                        >
                          <span className="h-2 w-2 rounded-sm" style={{ background: seg.c }} />
                          <span className="font-semibold text-slate-800">{v}</span> {seg.label}
                        </button>
                      );
                    })}
                    <span className="text-slate-400">
                      {people.length} people in lock — <span className="text-slate-500">{lockLabel}</span>
                    </span>
                  </div>

                  {utilizationBySquad.length > 1 && (
                    <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        By squad
                      </p>
                      {utilizationBySquad.map((row) => (
                        <div key={row.squad} className="flex items-center gap-3">
                          <span className="w-24 shrink-0 truncate text-[11px] text-slate-600" title={row.squad}>
                            {row.squad}
                          </span>
                          <div className="flex h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                            {MIX_SEGMENTS.map((seg) => {
                              const v =
                                seg.key === "over" ? row.over : seg.key === "under" ? row.under : row.onTrack;
                              const pct = Math.round((v / Math.max(1, row.total)) * 100);
                              return v > 0 ? (
                                <button
                                  type="button"
                                  key={seg.key}
                                  onClick={() => setBucket((b) => (b === seg.key ? "all" : seg.key))}
                                  style={{ width: `${pct}%`, background: seg.c }}
                                  title={`${row.squad} · ${seg.label}: ${v}`}
                                  aria-label={`${row.squad} · ${seg.label}: ${v} — filter People below`}
                                  aria-pressed={bucket === seg.key}
                                  className={bucket === seg.key ? "ring-1 ring-inset ring-slate-900/50" : ""}
                                />
                              ) : null;
                            })}
                          </div>
                          <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-slate-400">
                            {row.total}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {needsConversation.length > 0 && (
                <div className="bg-white rounded-xl shadow-sm px-6 py-5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="text-xs font-semibold text-slate-700">Needs a conversation</h3>
                    <span className="text-[11px] tabular-nums text-slate-400">
                      {needsConversation.length} {needsConversation.length === 1 ? "person" : "people"}
                    </span>
                  </div>
                  <p className="mt-0.5 mb-3 text-[11px] text-slate-400">{NEEDS_CONVERSATION_HINT}</p>
                  <div className="max-h-96 overflow-y-auto overflow-x-auto rounded-lg border border-slate-100">
                    <table className="w-full min-w-[420px] text-sm">
                      <thead className="sticky top-0 z-10 bg-white text-[11px] uppercase tracking-wide text-slate-500">
                        <tr className="border-b border-slate-100">
                          <th className="px-2 py-1.5 text-left font-semibold">Person</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Squad · project</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Why</th>
                          <th className="px-2 py-1.5 text-right font-semibold">WIP</th>
                        </tr>
                      </thead>
                      <tbody>
                        {needsConversation.map((p) => {
                          const reasons = conversationReasons(p);
                          const tone = reasons.some((r) => r.label.startsWith("Over-utilized"))
                            ? "bg-red-50/40"
                            : "bg-amber-50/40";
                          return (
                            <tr key={p.userId} className={`border-b border-slate-50 hover:bg-slate-50/60 ${tone}`}>
                              <td className="px-2 py-2">
                                <Link
                                  href={`/performance/people/${p.userId}`}
                                  className="font-medium text-slate-800 hover:text-indigo-600"
                                >
                                  {p.name}
                                </Link>
                              </td>
                              <td className="px-2 py-2 text-slate-500">
                                {p.squad} <span className="text-slate-300">·</span> {p.primaryProject ?? "—"}
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex flex-wrap gap-1">
                                  {reasons.map((r) => (
                                    <span
                                      key={r.label}
                                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${r.tone}`}
                                    >
                                      {r.label}
                                    </span>
                                  ))}
                                </div>
                              </td>
                              <td className="px-2 py-2 text-right text-slate-600 tabular-nums">
                                {p.wipIssues} {p.wipIssues === 1 ? "issue" : "issues"} · {p.wipSp} SP
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* People */}
          <div className="bg-white rounded-xl shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-5 pb-3">
              <h2 className="font-semibold text-slate-900">People</h2>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  aria-label="Search people"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, role, tribe, squad, GitHub…"
                  className="w-full sm:w-56 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
                {(unmappedCount > 0 || unmappedOnly) && (
                  <button
                    type="button"
                    aria-pressed={unmappedOnly}
                    onClick={() => setUnmappedOnly((v) => !v)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      unmappedOnly
                        ? "border-amber-400 bg-amber-50 text-amber-800"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {unmappedCount} without GitHub
                  </button>
                )}
                <span className="text-xs text-slate-500">
                  {sortedRows.length === bucketRows.length
                    ? `${bucketRows.length} people`
                    : `${sortedRows.length} of ${bucketRows.length}`}
                </span>
                <div className="flex items-center gap-1.5">
                  {([
                    ["all", "All"],
                    ...(isAdmin
                      ? ([["over", "Over"], ["on_track", "On track"], ["under", "Under"]] as const)
                      : []),
                    ["wip", "High WIP"],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={bucket === key}
                      onClick={() => setBucket(key as Bucket)}
                      className={`rounded-full border px-3 py-1 text-sm ${
                        bucket === key
                          ? "border-indigo-500 bg-indigo-50 text-indigo-700 font-medium"
                          : "border-slate-200 text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {sortedRows.length > 0 ? (
              <div className="overflow-x-auto border-t border-slate-100">
                <table className="w-full text-sm whitespace-nowrap">
                  <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                    <tr className="border-b border-slate-100">
                      {sortableTh("name", "Person", "left", "px-4")}
                      <th className="px-3 py-2 text-left font-semibold">Role</th>
                      {isAdmin && <th className="px-3 py-2 text-left font-semibold">Level</th>}
                      <th className="px-3 py-2 text-left font-semibold">Tribe</th>
                      {sortableTh("squad", "Squad", "left")}
                      <th className="px-3 py-2 text-left font-semibold">GitHub</th>
                      {sortableTh("primaryProject", "Primary project", "left")}
                      {isAdmin && sortableTh("util", "Util %", "right")}
                      {sortableTh("done", "Done / expected SP", "right")}
                      {sortableTh("totalSp", "Total SP", "right")}
                      {sortableTh("wipIssues", "WIP issues", "right")}
                      {sortableTh("wipSp", "WIP SP", "right")}
                    </tr>
                  </thead>
                  <tbody className={loading ? "opacity-50" : ""}>
                    {sortedRows.map((p) => {
                      const tone =
                        p.utilizationStatus === "OVER_UTILIZED"
                          ? "bg-red-50/40"
                          : p.utilizationStatus === "UNDER_UTILIZED"
                          ? "bg-amber-50/40"
                          : "";
                      return (
                        <tr key={p.userId} className={`border-b border-slate-50 hover:bg-slate-50/60 ${tone}`}>
                          <td className="px-4 py-2.5">
                            <Link href={`/performance/people/${p.userId}`} className="font-medium text-slate-900 hover:text-indigo-600">
                              {p.name}
                            </Link>
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{p.role ?? "—"}</td>
                          {isAdmin && <td className="px-3 py-2.5 text-slate-500">{p.level ?? "—"}</td>}
                          <td className="px-3 py-2.5 text-slate-500">{p.tribe ?? "—"}</td>
                          <td className="px-3 py-2.5 text-slate-500">{p.squad}</td>
                          <td className="px-3 py-2.5">
                            {p.githubLogin ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                                @{p.githubLogin}
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700"
                                title="No GitHub login linked — PRs, commits, and reviews cannot be attributed to this person."
                              >
                                Not linked
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{p.primaryProject ?? "—"}</td>
                          {isAdmin && (
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                              {p.utilizationRatio == null ? "—" : `${Math.round(p.utilizationRatio * 100)}%`}
                            </td>
                          )}
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                            {p.completedPoint} / {p.expectedPoints}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{p.totalSp}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{p.wipIssues}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{p.wipSp}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="px-6 py-10 text-center text-sm text-slate-500 border-t border-slate-100">
                No people match this filter.
              </div>
            )}
            <p className="px-6 py-3 text-xs text-slate-400">
              Primary project is the person’s most common Jira project. The WIP grid above uses every
              issue’s project key, so shared-project work doesn’t disappear. Role, level, and tribe come
              from Settings → Team Roster; GitHub reflects the linked login there. Only people with Jira
              activity in the selected period appear in this table — widen the date range above to find
              someone who isn’t showing up.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
