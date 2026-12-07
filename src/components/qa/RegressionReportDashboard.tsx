"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeKpis,
  DEFAULT_PAGE_SIZE,
  entriesToCsv,
  filterEntries,
  filterOptions,
  initials,
  isFiltering,
  NO_FILTERS,
  PAGE_SIZES,
  pageWindow,
  paginate,
  pickBaseline,
  sortEntries,
  type Filters,
  type RegressionEntry,
  type SortDirection,
  type SortField,
} from "@/lib/qa/regressionDashboard";

const CARD = "bg-white rounded-xl border border-slate-200/80 shadow-xs";
const SELECT = "py-1.5 pl-2.5 pr-8 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500";
const CHART_BARS = 12;

const SQUAD_BADGES = [
  "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  "bg-purple-50 text-purple-700 border-purple-200/80",
  "bg-sky-50 text-sky-700 border-sky-200/80",
  "bg-amber-50 text-amber-700 border-amber-200/80",
  "bg-rose-50 text-rose-700 border-rose-200/80",
];
/** The same squad always gets the same colour, without a fixed list of squad names. */
function squadBadge(squad: string): string {
  let h = 0;
  for (const ch of squad) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SQUAD_BADGES[h % SQUAD_BADGES.length];
}

const hours = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}h`);
/** Time saved against the baseline shows as a minus (faster), overrun as a plus, as in the mock-up. */
const reductionLabel = (r: number) => (r >= 0 ? `-${r.toFixed(1)}%` : `+${Math.abs(r).toFixed(1)}%`);
const passTone = (p: number) => (p >= 90 ? "emerald" : p >= 75 ? "amber" : "rose");
const TEXT_TONE = { emerald: "text-emerald-700", amber: "text-amber-700", rose: "text-rose-700" } as const;
const BAR_TONE = { emerald: "bg-emerald-500", amber: "bg-amber-500", rose: "bg-rose-500" } as const;

function Icon({ d, className = "w-4 h-4" }: { d: string; className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={d} />
    </svg>
  );
}
const ICON = {
  chart: "M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z",
  download: "M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4",
  clock: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z",
  down: "M13 17h8m0 0V9m0 8l-8-8-4 4-6-6",
  check: "M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z",
  box: "M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10",
  calendar: "M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z",
  search: "M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z",
  x: "M6 18L18 6M6 6l12 12",
  left: "M15 19l-7-7 7-7",
  right: "M9 5l7 7-7 7",
  trend: "M13 7h8m0 0v8m0-8l-8 8-4-4-6 6",
};

function Kpi({ label, icon, tone, children, foot }: { label: string; icon: string; tone: string; children: React.ReactNode; foot: React.ReactNode }) {
  return (
    <div className={`${CARD} p-5`}>
      <div className="flex items-center justify-between text-slate-500 mb-2">
        <span className="text-xs font-semibold uppercase tracking-wider">{label}</span>
        <div className={`p-1.5 rounded-md ${tone}`}>
          <Icon d={icon} />
        </div>
      </div>
      <div className="flex items-baseline gap-2">{children}</div>
      <div className="mt-2 text-xs">{foot}</div>
    </div>
  );
}

function StatusChip({ status }: { status: RegressionEntry["status"] }) {
  return status === "in_progress" ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200/60">
      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 motion-safe:animate-pulse" />
      In progress
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/60">
      <Icon d="M5 13l4 4L19 7" className="w-3 h-3" />
      Complete
    </span>
  );
}

function PlatformCell({ hoursValue, executor, dot }: { hoursValue: number | null; executor: string | null; dot: string }) {
  if (hoursValue === null) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-xs text-slate-400 bg-slate-50 border border-slate-200/60 rounded">
        <Icon d={ICON.clock} className="w-3.5 h-3.5" />
        Pending
      </span>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="font-semibold text-slate-900 tabular-nums">{hours(hoursValue)}</span>
      {executor && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 rounded-full text-[11px] text-slate-700 border border-slate-200" title={executor}>
          <span className={`w-4 h-4 rounded-full ${dot} text-white flex items-center justify-center text-[9px] font-bold`}>{initials(executor)}</span>
          <span className="font-medium hidden lg:inline">{executor.split(/\s+/)[0]}</span>
        </span>
      )}
    </div>
  );
}

function TrendChart({ entries, baseline, onOpen }: { entries: RegressionEntry[]; baseline: number; onOpen: (e: RegressionEntry) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const shown = entries.slice(0, CHART_BARS);
  const tallest = Math.max(baseline, ...shown.flatMap((e) => [e.iosHours ?? 0, e.androidHours ?? 0]));
  const top = Math.max(5, Math.ceil((tallest * 1.1) / 5) * 5);
  const y = (v: number) => 200 - (v / top) * 180;
  const ticks = Array.from({ length: top / 5 + 1 }, (_, i) => i * 5).filter((t) => Math.abs(t - baseline) > top / 20);
  const step = 720 / Math.max(1, shown.length);
  const barW = Math.max(8, Math.min(18, step * 0.28));
  const hovered = shown.find((e) => e.id === hover);

  return (
    <div className={`${CARD} p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Execution Efficiency Trend</h2>
          <p className="text-xs text-slate-500">
            iOS and Android hours for the first {Math.min(CHART_BARS, entries.length)} of {entries.length.toLocaleString()} rows, against the {baseline.toFixed(1)}h baseline
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-indigo-600 inline-block" />iOS Hours</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-purple-500 inline-block" />Android Hours</span>
          <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-rose-500 inline-block" />{baseline.toFixed(0)}h Baseline</span>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="py-10 text-center text-sm text-slate-500">Nothing to chart for these filters.</p>
      ) : (
        <div className="w-full overflow-x-auto">
          <div className="min-w-[700px] h-64 relative pt-4 pb-6">
            <svg className="w-full h-full overflow-visible" viewBox="0 0 800 220" preserveAspectRatio="none" role="img" aria-label="Bar chart of iOS and Android execution hours per release">
              {ticks.map((t) => (
                <g key={t}>
                  <line x1="40" y1={y(t)} x2="780" y2={y(t)} stroke="#E2E8F0" strokeWidth="1" />
                  <text x="32" y={y(t) + 4} fill="#94A3B8" fontSize="10" textAnchor="end">{t}h</text>
                </g>
              ))}
              <line x1="40" y1={y(baseline)} x2="780" y2={y(baseline)} stroke="#F43F5E" strokeWidth="1.5" strokeDasharray="4,4" />
              <text x="32" y={y(baseline) + 4} fill="#F43F5E" fontSize="10" fontWeight="600" textAnchor="end">{baseline.toFixed(0)}h</text>
              {shown.map((e, i) => {
                const cx = 50 + i * step + step / 2;
                const bar = (v: number | null, x: number, fill: string) =>
                  v === null ? <rect x={x} y="196" width={barW} height="4" fill="#CBD5E1" rx="2" /> : <rect x={x} y={y(v)} width={barW} height={200 - y(v)} fill={fill} rx="3" />;
                return (
                  <g key={e.id} className="cursor-pointer" onMouseEnter={() => setHover(e.id)} onMouseLeave={() => setHover(null)} onClick={() => onOpen(e)}>
                    <title>{`${e.release} · ${e.squad}: iOS ${hours(e.iosHours)}, Android ${hours(e.androidHours)}`}</title>
                    <rect x={cx - step / 2 + 2} y="10" width={step - 4} height="190" fill={hover === e.id ? "rgba(241,245,249,0.7)" : "transparent"} rx="6" />
                    {bar(e.iosHours, cx - barW - 1, "#4F46E5")}
                    {bar(e.androidHours, cx + 1, "#8B5CF6")}
                    <text x={cx} y="214" fill={hover === e.id ? "#0F172A" : "#64748B"} fontSize="10" fontWeight={hover === e.id ? "600" : "500"} textAnchor="middle">{e.release}</text>
                  </g>
                );
              })}
            </svg>
            {hovered && (
              <div className="absolute top-2 right-4 bg-slate-900 text-white text-xs rounded-lg p-3 shadow-lg pointer-events-none z-10 border border-slate-700">
                <div className="font-bold border-b border-slate-700 pb-1 mb-1.5 flex items-center justify-between gap-3">
                  <span>Release {hovered.release}</span>
                  <span className="text-indigo-300 text-[10px] uppercase tracking-wider">{hovered.squad}</span>
                </div>
                <div className="space-y-1 text-slate-300">
                  <div className="flex justify-between gap-4"><span>iOS:</span><span className="font-semibold text-white tabular-nums">{hovered.iosHours === null ? "Pending" : hours(hovered.iosHours)}</span></div>
                  <div className="flex justify-between gap-4"><span>Android:</span><span className="font-semibold text-white tabular-nums">{hovered.androidHours === null ? "Pending" : hours(hovered.androidHours)}</span></div>
                  <div className="flex justify-between gap-4 border-t border-slate-800 pt-1"><span>Average:</span><span className="font-bold text-white tabular-nums">{hovered.averageHours === null ? "In progress" : hours(hovered.averageHours)}</span></div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Drawer({ entry, baseline, onClose }: { entry: RegressionEntry; baseline: number; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (ev: KeyboardEvent) => ev.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const base = entry.baselineHours ?? baseline;
  const avg = entry.averageHours;
  const tone = entry.passRatePct === null ? null : passTone(entry.passRatePct);
  return (
    <div className="fixed inset-0 z-50 overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="regression-drawer-title">
      <div onClick={onClose} className="fixed inset-0 bg-slate-900/40" />
      <div className="fixed inset-y-0 right-0 pl-10 max-w-full flex">
        <div className="w-screen max-w-md bg-white shadow-2xl border-l border-slate-200 flex flex-col">
          <div className="p-6 border-b border-slate-200 bg-slate-50/50">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="regression-drawer-title" className="text-xl font-bold text-slate-900 tracking-tight">Release {entry.release}</h2>
                  <span className={`px-2 py-0.5 rounded text-xs font-semibold border ${squadBadge(entry.squad)}`}>{entry.squad}</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">{entry.year ? `Year ${entry.year} · ` : ""}{entry.platformLabel && entry.platformLabel !== "—" ? entry.platformLabel : "Regression"} execution details</p>
              </div>
              <button ref={closeRef} onClick={onClose} aria-label="Close" className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60">
                <Icon d={ICON.x} className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-4 flex items-center justify-between">
              <StatusChip status={entry.status} />
              <span className="text-xs font-medium text-slate-500">Duration: <strong className="text-slate-900 tabular-nums">{entry.totalDays ?? "—"} day(s)</strong></span>
            </div>
          </div>
          <div className="p-6 overflow-y-auto space-y-6 flex-1">
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">Average hours</span>
                <span className="text-xl font-bold text-slate-900 tabular-nums mt-0.5 block">{avg === null ? "Pending" : hours(avg)}</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">vs {base.toFixed(0)}h baseline</span>
                {entry.reduction === null ? (
                  <span className="text-sm font-semibold text-slate-400 mt-1 block">N/A</span>
                ) : (
                  <span className={`text-xl font-bold tabular-nums mt-0.5 block ${entry.reduction >= 0 ? "text-emerald-600" : "text-rose-600"}`}>{reductionLabel(entry.reduction)}</span>
                )}
              </div>
            </div>
            {avg !== null && (
              <div className="p-4 bg-indigo-50/50 rounded-xl border border-indigo-100 space-y-2">
                <div className="flex justify-between text-xs font-semibold">
                  <span className="text-indigo-900">Efficiency vs baseline</span>
                  <span className="text-indigo-700 tabular-nums">{avg.toFixed(1)}h / {base.toFixed(1)}h</span>
                </div>
                <div className="w-full bg-indigo-100 rounded-full h-2 overflow-hidden">
                  <div className={`h-2 rounded-full ${avg <= base ? "bg-indigo-600" : "bg-rose-500"}`} style={{ width: `${Math.min(100, (avg / base) * 100)}%` }} />
                </div>
                <p className="text-[11px] text-indigo-700">{avg <= base ? `${(base - avg).toFixed(1)}h under the baseline.` : `${(avg - base).toFixed(1)}h over the baseline.`}</p>
              </div>
            )}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">Execution timeline</h3>
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className={`flex items-center justify-between p-2.5 rounded-lg border ${entry.dates[i] ? "border-slate-200 bg-white" : "border-dashed border-slate-200 bg-slate-50/50"}`}>
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center">{i + 1}</span>
                      <span className="text-xs font-medium text-slate-800">Day {i + 1}</span>
                    </div>
                    <span className="text-xs font-medium text-slate-600 tabular-nums">{entry.dates[i] ?? "Not required"}</span>
                  </div>
                ))}
                {entry.dates.length > 3 && <p className="text-[11px] text-slate-500">+{entry.dates.length - 3} more day(s): {entry.dates.slice(3).join(", ")}</p>}
              </div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">Platform executors</h3>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ["iOS", entry.iosHours, entry.iosExecutor, "bg-indigo-600", "text-indigo-600"],
                    ["Android", entry.androidHours, entry.androidExecutor, "bg-purple-600", "text-purple-600"],
                  ] as const
                ).map(([name, h, who, dot, text]) => (
                  <div key={name} className="p-3 rounded-lg border border-slate-200 bg-white space-y-2">
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-bold ${text}`}>{name}</span>
                      <span className="text-xs font-bold text-slate-900 tabular-nums">{h === null ? "Pending" : hours(h)}</span>
                    </div>
                    {who ? (
                      <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                        <span className={`w-5 h-5 rounded-full ${dot} text-white text-[10px] font-bold flex items-center justify-center`}>{initials(who)}</span>
                        <span className="text-xs text-slate-700 truncate">{who}</span>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400 italic">Unassigned</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">Test pass rate</span>
                <span className="text-sm font-bold text-slate-900 tabular-nums">{entry.passRatePct === null ? "—" : `${entry.passRatePct}%`}</span>
              </div>
              <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                {tone && <div className={`h-2 rounded-full ${BAR_TONE[tone]}`} style={{ width: `${entry.passRatePct}%` }} />}
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 pt-1">
                <span>Passed: <strong className="text-slate-700 tabular-nums">{entry.passed ?? "—"}</strong></span>
                <span>Total: <strong className="text-slate-700 tabular-nums">{entry.total ?? "—"}</strong></span>
              </div>
            </div>
          </div>
          <div className="p-4 border-t border-slate-200 bg-slate-50/50">
            <button onClick={onClose} className="w-full py-2 px-4 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shadow-xs">Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}

const COLUMNS: { field: SortField; label: string; right?: boolean }[] = [
  { field: "release", label: "Release / Sign-off" },
  { field: "squad", label: "Squad" },
  { field: "totalDays", label: "Execution Window" },
  { field: "iosHours", label: "iOS Execution" },
  { field: "androidHours", label: "Android Execution" },
  { field: "averageHours", label: "Avg & Reduction" },
  { field: "passRatePct", label: "Pass Rate", right: true },
];

export default function RegressionReportDashboard({ entries }: { entries: RegressionEntry[] }) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<{ field: SortField | null; direction: SortDirection }>({ field: null, direction: "asc" });
  const [showChart, setShowChart] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [open, setOpen] = useState<RegressionEntry | null>(null);

  const options = useMemo(() => filterOptions(entries), [entries]);
  const baseline = useMemo(() => pickBaseline(entries), [entries]);
  const filtered = useMemo(() => filterEntries(entries, filters), [entries, filters]);
  const sorted = useMemo(() => sortEntries(filtered, sort.field, sort.direction), [filtered, sort]);
  const kpis = useMemo(() => computeKpis(filtered, baseline), [filtered, baseline]);
  const view = paginate(sorted, page, pageSize);
  const active = isFiltering(filters);

  const change = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const toggleSort = (field: SortField) => {
    setSort((s) => (s.field !== field ? { field, direction: "asc" } : s.direction === "asc" ? { field, direction: "desc" } : { field: null, direction: "asc" }));
    setPage(1);
  };
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([entriesToCsv(sorted)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `regression-execution-efficiency-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-2 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Regression Execution Efficiency</h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200/80">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-600" />
              Baseline: {baseline.toFixed(1)}h
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-1">Regression execution time per release and squad against the {baseline.toFixed(0)}-hour baseline, read from TCMS. View only: edit hours and dates in TCMS.</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowChart((v) => !v)}
            aria-pressed={showChart}
            className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border shadow-xs ${showChart ? "bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"}`}
          >
            <Icon d={ICON.chart} />
            {showChart ? "Hide Trend Chart" : "Show Trend Chart"}
          </button>
          <button type="button" onClick={exportCsv} disabled={sorted.length === 0} className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 shadow-xs disabled:opacity-40">
            <Icon d={ICON.download} className="w-4 h-4 text-slate-300" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi label="Avg Execution Time" icon={ICON.clock} tone="bg-slate-100 text-slate-600" foot={
          kpis.deltaHours === null ? <span className="text-slate-400">No hours recorded</span> : (
            <span className={`flex items-center gap-1.5 font-medium ${kpis.deltaHours >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
              <Icon d={ICON.trend} className="w-3.5 h-3.5" />
              {kpis.deltaHours >= 0 ? "-" : "+"}{Math.abs(kpis.deltaHours).toFixed(1)}h vs baseline
            </span>
          )}>
          <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">{kpis.avgHours === null ? "N/A" : hours(kpis.avgHours)}</span>
        </Kpi>
        <Kpi label="Avg Time Reduction" icon={ICON.down} tone="bg-indigo-50 text-indigo-600" foot={<span className="text-slate-500">Efficiency gain over the {baseline.toFixed(0)}h benchmark</span>}>
          <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">{kpis.avgReduction === null ? "N/A" : `${kpis.avgReduction.toFixed(1)}%`}</span>
        </Kpi>
        <Kpi label="Avg Pass Rate" icon={ICON.check} tone="bg-emerald-50 text-emerald-600" foot={
          <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
            <div className="bg-emerald-500 h-1.5 rounded-full" style={{ width: `${Math.min(100, Math.max(0, kpis.avgPassRate ?? 0))}%` }} />
          </div>}>
          <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">{kpis.avgPassRate === null ? "N/A" : `${kpis.avgPassRate.toFixed(1)}%`}</span>
        </Kpi>
        <Kpi label="Releases Tracked" icon={ICON.box} tone="bg-sky-50 text-sky-600" foot={
          <span className="text-slate-500 font-medium flex items-center gap-1">
            <Icon d={ICON.calendar} className="w-3.5 h-3.5 text-slate-400" />
            {kpis.avgDays === null ? "—" : `${kpis.avgDays.toFixed(1)} days avg`} · {kpis.count.toLocaleString()} squad {kpis.count === 1 ? "line" : "lines"}
          </span>}>
          <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">{kpis.releases.toLocaleString()}</span>
          <span className="text-xs text-slate-500 font-medium">{kpis.releases === 1 ? "release" : "releases"}</span>
        </Kpi>
      </div>

      {showChart && <TrendChart entries={sorted} baseline={baseline} onOpen={setOpen} />}

      <div className={`${CARD} overflow-hidden`}>
        <div className="p-4 sm:p-5 border-b border-slate-200/80 bg-slate-50/50">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400"><Icon d={ICON.search} /></div>
              <input
                type="search"
                value={filters.q}
                onChange={(e) => change({ q: e.target.value })}
                placeholder="Search release or squad, e.g. 2026.11.1"
                aria-label="Search releases"
                className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1 text-xs text-slate-500 font-medium">Platform:
                <select value={filters.platform} onChange={(e) => change({ platform: e.target.value as Filters["platform"] })} className={SELECT}>
                  <option value="">All platforms</option><option value="iOS">iOS</option><option value="Android">Android</option>
                </select>
              </label>
              <label className="flex items-center gap-1 text-xs text-slate-500 font-medium">Squad:
                <select value={filters.squad} onChange={(e) => change({ squad: e.target.value })} className={SELECT}>
                  <option value="">All squads</option>
                  {options.squads.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1 text-xs text-slate-500 font-medium">Year:
                <select value={filters.year} onChange={(e) => change({ year: e.target.value })} className={SELECT}>
                  <option value="">All years</option>
                  {options.years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </label>
              {active && (
                <button type="button" onClick={() => change(NO_FILTERS)} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-600 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100">
                  <Icon d={ICON.x} className="w-3.5 h-3.5" />Clear filters
                </button>
              )}
            </div>
          </div>
        </div>

        <div role="region" tabIndex={0} aria-label="Regression report table" className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <caption className="sr-only">Regression execution by release and squad: window, hours and executors per platform, average and reduction against the baseline, and pass rate. Click a column to sort and a row for details.</caption>
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase tracking-wider select-none">
                {COLUMNS.map((c) => (
                  <th key={c.field} scope="col" aria-sort={sort.field === c.field ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className={`p-0 ${c.right ? "text-right" : ""}`}>
                    <button type="button" onClick={() => toggleSort(c.field)} className={`w-full py-3.5 px-4 uppercase tracking-wider font-semibold hover:bg-slate-100/80 flex items-center gap-1.5 ${c.right ? "justify-end pr-6" : ""}`}>
                      {c.label}
                      {sort.field === c.field && <span className="text-indigo-600 font-bold">{sort.direction === "asc" ? "↑" : "↓"}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {view.items.length === 0 ? (
                <tr>
                  <td colSpan={COLUMNS.length} className="py-12 text-center text-slate-500">
                    <p className="text-sm font-medium text-slate-900">{entries.length === 0 ? "TCMS has no regression sign-offs yet" : "No matching releases found"}</p>
                    {entries.length > 0 && (
                      <>
                        <p className="text-xs text-slate-500 mt-1">Try refining your search or clear the platform, squad and year filters.</p>
                        <button type="button" onClick={() => change(NO_FILTERS)} className="mt-2 text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline">Reset all filters</button>
                      </>
                    )}
                  </td>
                </tr>
              ) : (
                view.items.map((e) => {
                  const tone = e.passRatePct === null ? null : passTone(e.passRatePct);
                  return (
                    <tr key={e.id} onClick={() => setOpen(e)} className="hover:bg-slate-50/80 cursor-pointer group">
                      <td className="py-3.5 px-4">
                        <div className="space-y-1">
                          <button type="button" onClick={(ev) => { ev.stopPropagation(); setOpen(e); }} className="font-semibold text-indigo-600 group-hover:underline tabular-nums text-left">{e.release}</button>
                          <div><StatusChip status={e.status} /></div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className={`inline-block px-2.5 py-1 rounded-md text-xs font-semibold border ${squadBadge(e.squad)}`}>{e.squad}</span>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-slate-700 tabular-nums">{e.windowText}</span>
                          {e.totalDays !== null && <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">{e.totalDays}d</span>}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap"><PlatformCell hoursValue={e.iosHours} executor={e.iosExecutor} dot="bg-indigo-600" /></td>
                      <td className="py-3.5 px-4 whitespace-nowrap"><PlatformCell hoursValue={e.androidHours} executor={e.androidExecutor} dot="bg-purple-600" /></td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {e.averageHours === null ? (
                          <span className="text-xs text-slate-400 italic">Calculating…</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 tabular-nums">{hours(e.averageHours)}</span>
                            {e.reduction !== null && (
                              <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold border tabular-nums ${e.reduction >= 0 ? "bg-emerald-50 text-emerald-700 border-emerald-200/80" : "bg-rose-50 text-rose-700 border-rose-200/80"}`}>{reductionLabel(e.reduction)}</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right pr-6 whitespace-nowrap">
                        {tone === null || e.passRatePct === null ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <div className="inline-block text-right">
                            <span className={`font-bold tabular-nums text-sm ${TEXT_TONE[tone]}`}>{e.passRatePct}%</span>
                            <div className="w-20 bg-slate-100 rounded-full h-1.5 mt-1 ml-auto overflow-hidden"><div className={`h-1.5 rounded-full ${BAR_TONE[tone]}`} style={{ width: `${e.passRatePct}%` }} /></div>
                            <p className="text-[10px] text-slate-400 mt-0.5 tabular-nums">{e.passed ?? 0} / {e.total ?? 0} passed</p>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 sm:px-6 border-t border-slate-200/80 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-xs text-slate-500" aria-live="polite">
            Showing <span className="font-semibold text-slate-900 tabular-nums">{view.from}</span> to <span className="font-semibold text-slate-900 tabular-nums">{view.to}</span> of <span className="font-semibold text-slate-900 tabular-nums">{sorted.length.toLocaleString()}</span> {sorted.length === 1 ? "line" : "lines"}
            {active && ` (filtered from ${entries.length.toLocaleString()})`}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <label className="flex items-center gap-1.5 text-xs text-slate-500 font-medium">Rows per page:
              <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} className="py-1 px-2 text-xs bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:ring-1 focus:ring-indigo-500">
                {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <nav aria-label="Pagination" className="flex items-center gap-1">
              <button type="button" aria-label="Previous page" disabled={view.page <= 1} onClick={() => setPage(view.page - 1)} className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"><Icon d={ICON.left} /></button>
              {pageWindow(view.page, view.pageCount).map((n, i) =>
                n === "gap" ? (
                  <span key={`g${i}`} className="px-1 text-xs text-slate-400" aria-hidden="true">…</span>
                ) : (
                  <button key={n} type="button" onClick={() => setPage(n)} aria-label={`Page ${n}`} aria-current={n === view.page ? "page" : undefined} className={`min-w-8 px-2 py-1.5 rounded-lg border text-xs font-semibold tabular-nums ${n === view.page ? "bg-slate-900 border-slate-900 text-white" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"}`}>{n}</button>
                ),
              )}
              <button type="button" aria-label="Next page" disabled={view.page >= view.pageCount} onClick={() => setPage(view.page + 1)} className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"><Icon d={ICON.right} /></button>
            </nav>
          </div>
        </div>
      </div>

      {open && <Drawer entry={open} baseline={baseline} onClose={() => setOpen(null)} />}
    </div>
  );
}
