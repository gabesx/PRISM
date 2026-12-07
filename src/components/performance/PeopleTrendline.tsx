"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { PeopleTrendline as TrendlineData, PersonTrendline } from "@/lib/performance/peopleTrendlineData";
import { TREND_METRICS, TREND_METRIC_KEYS, TREND_RULE, niceMax, type TrendBucket, type TrendDirection, type TrendlineMetric } from "@/lib/performance/peopleTrendline";

// Categorical palette (the design's eleven, plus one). Lines past the palette repeat a colour with a dotted stroke, so a person is
// never told apart by colour alone; the dashed stroke is reserved for an incomplete period.
const COLORS = ["#0284C7", "#EA580C", "#059669", "#DB2777", "#CA8A04", "#0891B2", "#7C3AED", "#334155", "#4F46E5", "#E11D48", "#0D9488", "#65A30D"];
const TOP_N = 8;
const MAX_PINNED = 3;
const MARGIN = { top: 34, right: 26, bottom: 34, left: 40 };

type Filter = "all" | TrendDirection;

// Neutral on purpose: a lower week is not "bad" (leave, estimates and the kind of work all move it, and for Defects or Bugs "rising" is the opposite of good).
const TREND_UI: Record<TrendDirection, { label: string; cls: string; icon: string }> = {
  rising: { label: "Rising", cls: "bg-indigo-50 text-indigo-700 border-indigo-200/80", icon: "M3 17l6-6 4 4 8-8M15 7h6v6" },
  falling: { label: "Falling", cls: "bg-amber-50 text-amber-800 border-amber-200/80", icon: "M3 7l6 6 4-4 8 8M15 17h6v-6" },
  steady: { label: "Steady", cls: "bg-slate-100 text-slate-600 border-slate-200/70", icon: "M5 12h14" },
  na: { label: "N/A", cls: "bg-white text-slate-400 border-slate-200", icon: "M8 12h8" },
};

const dayLabel = (k: string, o: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(`${k}T00:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${Math.round(n * 10) / 10}`);
const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
const sum = (a: (number | null)[] | undefined) => (a ?? []).reduce<number>((s, v) => s + (v ?? 0), 0);

type Resp = TrendlineData & { period: { start_date: string; end_date: string } };
type Phase = { status: "idle" } | { status: "error"; key: string; message: string } | { status: "ok"; key: string; view: TrendlineView; data: Resp };

function TrendBadge({ dir }: { dir: TrendDirection }) {
  const u = TREND_UI[dir];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${u.cls}`}>
      <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={u.icon} /></svg>
      {u.label}
    </span>
  );
}

function Sparkline({ values, color, buckets }: { values: (number | null)[]; color: string; buckets: TrendBucket[] }) {
  const w = 54, h = 20, pad = 2;
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const pts = values.map((v, i) => (v === null ? null : [pad + (i / Math.max(1, values.length - 1)) * (w - pad * 2), h - pad - (v / max) * (h - pad * 2)] as const));
  const last = buckets.length - 1;
  const solid = pts.filter((p, i): p is readonly [number, number] => p !== null && !(buckets[i]?.partial && i === last));
  const tail = pts[last] && buckets[last]?.partial && pts[last - 1] ? [pts[last - 1]!, pts[last]!] : null;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible" aria-hidden>
      <polyline fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" points={solid.map((p) => p.join(",")).join(" ")} />
      {tail && <polyline fill="none" stroke={color} strokeWidth="1.6" strokeDasharray="2 2" strokeLinecap="round" points={tail.map((p) => p.join(",")).join(" ")} />}
    </svg>
  );
}

/**
 * People trendline under Team breakdown: a weekly (monthly for long ranges) line per person for any count column of the table
 * (Completed, Total, Defects, Bugs, Confluence, GitHub PRs), a contributor roster, and a data table.
 * `query` is the Team breakdown's own applied filter string (dates, tribe, squad, search, health), so the two cannot drift apart.
 * Rendered only for admins and managers, and the API refuses everyone else.
 */
export type TrendlineView = "people" | "squads" | "tribes";
const NOUN = {
  people: { title: "People", one: "person", many: "people", col: "Contributor", list: "Contributors" },
  squads: { title: "Squad", one: "squad", many: "squads", col: "Squad", list: "Squads" },
  tribes: { title: "Tribe", one: "tribe", many: "tribes", col: "Tribe", list: "Tribes" },
} as const;

export default function PeopleTrendline({ query, view = "people" }: { query: string; view?: TrendlineView }) {
  const noun = NOUN[view];
  // The request key: a different view or filter is a different request, so a stale answer is never shown as current.
  const reqKey = `${query}|${view}`;
  const uid = useId();
  const [open, setOpen] = useState(true);
  const [metric, setMetric] = useState<TrendlineMetric>("completed_points");
  const [mode, setMode] = useState<"multiline" | "band">("multiline");
  const [phase, setPhase] = useState<Phase>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const [custom, setCustom] = useState<Set<number> | null>(null); // null = the top N for the metric
  const [pinned, setPinned] = useState<number[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [cursor, setCursor] = useState<number | null>(null);
  const [locked, setLocked] = useState<number | null>(null);
  const [tipY, setTipY] = useState(24);
  const [methodology, setMethodology] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [sort, setSort] = useState<{ by: "name" | "trend" | "total"; dir: "asc" | "desc" }>({ by: "total", dir: "desc" });
  const [width, setWidth] = useState(760);
  // The chart (and its measured wrapper) exists only for a result of this view with people in it; effects that attach to it depend on that.
  const chartMounted = phase.status === "ok" && phase.view === view && phase.data.people.length > 0;
  const wrap = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tipActive = useRef(false);

  useEffect(() => {
    if (!open) return;
    const c = new AbortController();
    fetch(`/api/performance/people-trendline?${query}${view === "people" ? "" : `&group=${view === "squads" ? "squad" : "tribe"}`}`, { cache: "no-store", signal: c.signal })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!ok || !d.success) throw new Error(d.message ?? "Failed to load the people trendline.");
        setPhase({ status: "ok", key: `${reqKey}#${attempt}`, view, data: d as Resp });
        setCustom(null);
        setPinned([]);
        setFilter("all");
        setCursor(null);
        setLocked(null);
      })
      .catch((e: Error) => { if (e.name !== "AbortError") setPhase({ status: "error", key: `${reqKey}#${attempt}`, message: e.message }); });
    return () => c.abort();
  }, [open, query, view, reqKey, attempt]);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(Math.max(300, Math.round(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, chartMounted]);

  // While a week's list is showing, the mouse wheel scrolls that list instead of the page (until it reaches either end).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const list = listRef.current;
      if (!tipActive.current || !list || list.scrollHeight <= list.clientHeight + 1) return;
      const atTop = list.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1 && e.deltaY > 0;
      if (atTop || atBottom) return;
      list.scrollTop += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [open, chartMounted]);

  const current = `${reqKey}#${attempt}`;
  const stale = phase.status !== "idle" && phase.key !== current;
  // Stale data may stay (dimmed) while a filter change reloads, but never across a view change: people lines must not sit under a Squad title.
  const sameKind = phase.status !== "ok" || phase.view === view;
  const loading = phase.status === "idle" || (phase.status === "error" && stale) || !sameKind;
  const data = phase.status === "ok" && sameKind ? phase.data : null;
  const meta = TREND_METRICS[metric];
  const unit = data?.granularity ?? "week";
  const buckets = useMemo(() => data?.buckets[meta.source] ?? data?.buckets.jira ?? [], [data, meta.source]);
  const axis = data?.buckets.jira ?? buckets;

  // Everyone, ranked by the metric (the table's own figure), largest first.
  const people = useMemo(() => {
    const total = (p: PersonTrendline) => p.table[metric] ?? sum(p.series[metric]);
    return [...(data?.people ?? [])].sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name));
  }, [data, metric]);
  const colorOf = useMemo(() => new Map((data?.people ?? []).map((p, i) => [p.user_id, { color: COLORS[i % COLORS.length]!, dash: i >= COLORS.length ? "1.5 3.5" : "" }])), [data]);
  const dirOf = (p: PersonTrendline): TrendDirection => p.trend[metric]?.direction ?? "na";
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: people.length, rising: 0, falling: 0, steady: 0, na: 0 };
    for (const p of people) c[p.trend[metric]?.direction ?? "na"]++;
    return c;
  }, [people, metric]);
  const filtered = useMemo(() => (filter === "all" ? people : people.filter((p) => (p.trend[metric]?.direction ?? "na") === filter)), [people, filter, metric]);
  const visible = useMemo(() => new Set(custom ?? people.slice(0, TOP_N).map((p) => p.user_id)), [custom, people]);
  const shown = useMemo(() => people.filter((p) => visible.has(p.user_id)), [people, visible]);
  const focus = useMemo(() => new Set<number>([...(hover !== null ? [hover] : []), ...pinned, ...(filter !== "all" ? filtered.map((p) => p.user_id) : [])]), [hover, pinned, filter, filtered]);
  const dimOthers = focus.size > 0 || mode === "band";

  const n = axis.length;
  const height = Math.round(Math.min(400, Math.max(300, width * 0.5)));
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const x = (i: number) => MARGIN.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const values = shown.flatMap((p) => (p.series[metric] ?? []).map((v) => v ?? 0));
  const yMax = niceMax(Math.max(0, ...values));
  const y = (v: number) => MARGIN.top + plotH - (v / yMax) * plotH;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 62))));
  const warmupLast = axis.reduce((m, b, i) => (b.warmup ? i : m), -1);
  const trailing = (pred: (b: TrendBucket) => boolean) => { let i = buckets.length; while (i > 0 && pred(buckets[i - 1]!)) i--; return i < buckets.length ? i : -1; };
  const partialFrom = trailing((b) => b.partial && !b.missing);
  const missingFrom = trailing((b) => b.missing);
  const leadMissing = (() => { let i = 0; while (i < buckets.length && buckets[i]!.missing) i++; return i < buckets.length ? i : 0; })();
  const stateOf = (i: number) => (buckets[i]?.missing ? "Not synced yet" : buckets[i]?.partial ? (i === buckets.length - 1 ? "In progress" : "Partial") : buckets[i]?.warmup ? "Ramp-up" : "Complete");

  function togglePin(id: number) {
    setPinned((p) => (p.includes(id) ? p.filter((v) => v !== id) : [...p.slice(-(MAX_PINNED - 1)), id]));
    setCustom((c) => new Set([...(c ?? visible), id]));
  }
  function toggleVisible(id: number) {
    setCustom((c) => {
      const next = new Set(c ?? visible);
      if (next.has(id)) { if (next.size > 1) next.delete(id); } else next.add(id);
      return next;
    });
    setPinned((p) => p.filter((v) => v !== id));
  }
  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    if (!n || locked !== null) return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * width;
    setTipY(Math.max(8, ((e.clientY - box.top) / box.height) * height - 20));
    setCursor(Math.min(n - 1, Math.max(0, Math.round(((px - MARGIN.left) / plotW) * (n - 1)))));
  }
  function onKeyDown(e: KeyboardEvent<SVGSVGElement>) {
    const last = n - 1;
    if (e.key === "ArrowRight") setCursor((c) => Math.min(last, (c ?? -1) + 1));
    else if (e.key === "ArrowLeft") setCursor((c) => Math.max(0, (c ?? 1) - 1));
    else if (e.key === "Home") setCursor(0);
    else if (e.key === "End") setCursor(last);
    else if (e.key === "Enter" || e.key === " ") setLocked((l) => (l === null ? (cursor ?? 0) : null));
    else if (e.key === "Escape") { setLocked(null); setCursor(null); }
    else return;
    if (cursor === null) setTipY(24);
    e.preventDefault();
  }

  const shownIndex = locked ?? cursor;
  const tip = shownIndex !== null && axis[shownIndex] ? shownIndex : null;
  useEffect(() => { tipActive.current = tip !== null; }, [tip]);
  const tipRows = useMemo(() => {
    if (tip === null) return [];
    const list = pinned.length ? people.filter((p) => pinned.includes(p.user_id)) : shown;
    return list.map((p) => ({ p, v: p.series[metric]?.[tip] ?? null })).sort((a, b) => (b.v ?? -1) - (a.v ?? -1));
  }, [tip, pinned, people, shown, metric]);

  const sortedForTable = useMemo(() => {
    const dirRank: Record<TrendDirection, number> = { rising: 0, steady: 1, falling: 2, na: 3 };
    const total = (p: PersonTrendline) => p.table[metric] ?? sum(p.series[metric]);
    const rank = (p: PersonTrendline) => dirRank[p.trend[metric]?.direction ?? "na"];
    return [...people].sort((a, b) => {
      const c = sort.by === "name" ? a.name.localeCompare(b.name) : sort.by === "trend" ? rank(a) - rank(b) : total(a) - total(b);
      return sort.dir === "asc" ? c : -c;
    });
  }, [people, sort, metric]);
  const hasOutside = people.some((p) => { const r = p.outside[metric]; return r && r.before + r.after + r.undated > 0; });
  const sortHeader = (by: "name" | "trend" | "total", label: string) => (
    <th scope="col" aria-sort={sort.by === by ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className="px-3 py-3 font-medium">
      <button type="button" onClick={() => setSort((s) => ({ by, dir: s.by === by ? (s.dir === "asc" ? "desc" : "asc") : by === "name" ? "asc" : "desc" }))} className="inline-flex items-center gap-1 rounded hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40">
        {label}<span aria-hidden className={sort.by === by ? "text-slate-900" : "text-slate-300"}>{sort.by === by ? (sort.dir === "asc" ? "↑" : "↓") : "↕"}</span>
      </button>
    </th>
  );

  const groups = useMemo(() => {
    const avail = new Set(data?.metrics ?? TREND_METRIC_KEYS);
    const by = new Map<string, TrendlineMetric[]>();
    for (const k of TREND_METRIC_KEYS) if (avail.has(k)) by.set(TREND_METRICS[k].group, [...(by.get(TREND_METRICS[k].group) ?? []), k]);
    return [...by.entries()];
  }, [data]);
  const range = data ? `${dayLabel(data.period.start_date)} – ${dayLabel(data.period.end_date)}` : "";
  const warmupText = axis.some((b) => b.warmup) ? `${dayLabel(axis[0]!.key)} – ${dayLabel(axis[warmupLast]!.key)}` : "";
  const recent = buckets.filter((b) => !b.partial && !b.missing && !b.warmup).slice(-TREND_RULE[unit].recent).map((b) => dayLabel(b.key));
  const lastPartial = partialFrom >= 0 ? dayLabel(buckets[partialFrom]!.key) : null;

  return (
    <section aria-label={`${noun.title} trendline`} className="border-t border-slate-200/80 print:hidden">
      <header className="flex flex-col gap-4 px-5 py-4 sm:px-7 sm:py-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={`${uid}-body`} className="flex items-center gap-2 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40">
              <svg className={`h-4 w-4 text-slate-500 transition-transform ${open ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="9 18 15 12 9 6" /></svg>
              <h3 className="text-lg font-semibold tracking-tight text-slate-900 sm:text-xl">{noun.title} trendline</h3>
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
              <svg className="h-3.5 w-3.5 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="M12 8v4" /><path d="M12 16h.01" /></svg>
              Admin &amp; Manager only
            </span>
          </div>
          <p className="text-sm text-slate-500">{meta.label} per {unit}{range && <> · <span className="font-medium text-slate-600">{range}</span></>}</p>
        </div>
        {open && (
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <div className="inline-flex items-center rounded-xl border border-slate-200/70 bg-slate-100 p-1" role="group" aria-label="Chart display mode">
              {([["multiline", "Multi-Line Trend"], ["band", "Team Range + Focus"]] as const).map(([m, label]) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{label}</button>
              ))}
            </div>
            <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200/70 bg-slate-100 p-1 pl-3 text-xs font-medium text-slate-600">
              Metric
              <select aria-label="Metric" value={metric} onChange={(e) => { setMetric(e.target.value as TrendlineMetric); setCustom(null); setPinned([]); setFilter("all"); }} className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60">
                {groups.map(([group, keys]) => (
                  <optgroup key={group} label={group}>{keys.map((k) => <option key={k} value={k}>{TREND_METRICS[k].label}</option>)}</optgroup>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => setMethodology((v) => !v)} aria-expanded={methodology} className={`inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium transition-colors hover:bg-slate-50 hover:text-slate-900 ${methodology ? "bg-slate-100 text-slate-900" : "bg-white text-slate-600"}`}>
              <svg className="h-4 w-4 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>
              Methodology
            </button>
          </div>
        )}
      </header>

      {open && methodology && (
        <div className="border-y border-slate-200 bg-slate-50/90 px-5 py-4 sm:px-7" data-testid="trendline-notes">
          <div className="grid grid-cols-1 gap-4 text-xs leading-relaxed text-slate-600 md:grid-cols-3">
            <div className="rounded-xl border border-slate-200/80 bg-white p-3.5">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-900"><span className="h-2 w-2 rounded-full bg-indigo-500" />Scope &amp; attribution</div>
              Matches the table&apos;s <span className="font-medium text-slate-800">{meta.column}</span> column and places each item in the {unit} it happened. This is a view of volume, not a productivity or performance rating: estimates, leave, assignments and the kind of work all move it.
              {view !== "people" && <> Each line adds up the {noun.one}&apos;s members, grouped like the table&apos;s {noun.one} rows (people with no {noun.one} are under Unassigned).</>}
              {meta.source === "jira" && <> Work is credited to the assignee (the tester for QA); defects and bugs use the table&apos;s Quality attribution.</>}
              {hasOutside && <span data-testid="outside-note"> Part of some people&apos;s table figure falls outside these {unit}s (finished after the range ends, or undated), so a line&apos;s total can be lower than the figure beside the name.</span>}
            </div>
            <div className="rounded-xl border border-slate-200/80 bg-white p-3.5">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-900"><span className="h-2 w-2 rounded-full bg-amber-500" />Ramp-up &amp; incomplete periods</div>
              The first {TREND_RULE[unit].warmup} {unit}{TREND_RULE[unit].warmup > 1 ? "s" : ""}{warmupText && <> (<span className="font-medium text-slate-800">{warmupText}</span>)</>} are shaded and left out of the trend label, because the table counts only work created in the range.
              {lastPartial ? <> The {unit} of <span className="font-medium text-slate-800">{lastPartial}</span> is still in progress, drawn dashed with a hollow marker, and is left out until it ends.</> : null}
            </div>
            <div className="rounded-xl border border-slate-200/80 bg-white p-3.5">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-900"><span className="h-2 w-2 rounded-full bg-emerald-500" />Trend label</div>
              <span className="font-medium text-slate-800">Rising</span> or <span className="font-medium text-slate-800">Falling</span> needs the last {TREND_RULE[unit].recent} complete {unit}{TREND_RULE[unit].recent > 1 ? "s" : ""}{recent.length ? <> (<span className="font-medium text-slate-800">{recent.join(" & ")}</span>)</> : null} to differ from the {TREND_RULE[unit].baselineMax} before by at least <span className="font-medium text-slate-800">25% and {meta.floor} {meta.unit}</span>. N/A means not enough history. A gap in a line means that period is not synced yet; <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">0</code> is a real zero.
            </div>
          </div>
        </div>
      )}

      {open && (
        <div id={`${uid}-body`}>
          {loading && <div role="status" aria-label="Loading the people trendline" className="m-5 h-64 animate-pulse rounded-xl bg-slate-100 sm:m-7" />}
          {phase.status === "error" && !stale && (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-5 pb-5 text-sm text-red-600 sm:px-7">
              {phase.message}
              <button type="button" onClick={() => setAttempt((v) => v + 1)} className="rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">Retry</button>
            </div>
          )}
          {data && people.length === 0 && <p className="px-5 pb-5 text-sm text-slate-500 sm:px-7">No {noun.many} match the current filters.</p>}
          {data && people.length > 0 && (
            <div className={`grid grid-cols-1 border-t border-slate-200 xl:grid-cols-12 ${stale ? "opacity-60" : ""}`} aria-busy={stale}>
              {/* Chart */}
              <div className="flex flex-col justify-between border-b border-slate-200 p-5 sm:p-7 xl:col-span-8 xl:border-b-0 xl:border-r">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="flex items-center gap-2"><span className="relative inline-block h-3.5 w-3.5 overflow-hidden rounded border border-slate-300/80 bg-slate-100"><span className="absolute inset-0 opacity-40" style={{ backgroundImage: "repeating-linear-gradient(-45deg,#94a3b8 0,#94a3b8 1px,transparent 0,transparent 4px)" }} /></span>Ramp-up window (excluded)</span>
                    <span className="flex items-center gap-2"><span className="inline-flex items-center"><span className="w-4 border-t-2 border-dashed border-slate-500" /><span className="-ml-0.5 h-2 w-2 rounded-full border-2 border-slate-600 bg-white" /></span>In progress{lastPartial ? ` (${lastPartial})` : ""}</span>
                    {mode === "band" && <span className="flex items-center gap-2"><span className="inline-block h-3.5 w-3.5 rounded border border-indigo-400/40 bg-indigo-500/15" />Team min–max range · median dashed</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    {pinned.length > 0 ? (
                      <button type="button" onClick={() => setPinned([])} className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100">
                        Pinned: {pinned.map((id) => people.find((p) => p.user_id === id)?.name.split(" ")[0]).join(", ")}
                        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><path d="M18 6L6 18M6 6l12 12" /></svg>
                      </button>
                    ) : <span className="hidden text-slate-400 sm:inline">Hover a line to isolate it · click a roster row to pin</span>}
                  </div>
                </div>

                <div ref={wrap} className="relative w-full select-none" data-testid="people-trendline">
                  <svg
                    viewBox={`0 0 ${width} ${height}`}
                    width="100%"
                    height={height}
                    tabIndex={0}
                    role="application"
                    aria-label={`${meta.label} per ${unit} for ${shown.length} ${noun.many}. Left and right arrow keys read each ${unit}; Enter locks the list so it can be scrolled; Escape releases it.`}
                    onPointerMove={onPointerMove}
                    onPointerLeave={() => { if (locked === null) setCursor(null); }}
                    onClick={() => setLocked((l) => (l === null ? cursor : null))}
                    onKeyDown={onKeyDown}
                    onBlur={() => { if (locked === null) setCursor(null); }}
                    className="block touch-pan-y overflow-visible rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                  >
                    <defs>
                      <pattern id={`${uid}-hatch`} width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse"><line x1="0" y1="0" x2="0" y2="8" stroke="#CBD5E1" strokeWidth="1.25" strokeOpacity="0.55" /></pattern>
                      <linearGradient id={`${uid}-band`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6366F1" stopOpacity="0.16" /><stop offset="100%" stopColor="#6366F1" stopOpacity="0.04" /></linearGradient>
                    </defs>
                    {warmupLast >= 0 && (
                      <g data-testid="warmup-band">
                        <rect x={x(0)} y={MARGIN.top} width={Math.max(0, x(warmupLast) - x(0))} height={plotH} fill="#F1F5F9" rx="4" />
                        <rect x={x(0)} y={MARGIN.top} width={Math.max(0, x(warmupLast) - x(0))} height={plotH} fill={`url(#${uid}-hatch)`} rx="4" />
                        <line x1={x(warmupLast)} x2={x(warmupLast)} y1={MARGIN.top} y2={MARGIN.top + plotH} stroke="#CBD5E1" strokeDasharray="3 3" />
                        <g transform={`translate(${(x(0) + x(warmupLast)) / 2},${MARGIN.top - 12})`}><rect x="-54" y="-11" width="108" height="18" rx="9" fill="#F1F5F9" stroke="#E2E8F0" /><text y="1.5" textAnchor="middle" fill="#64748B" fontSize="10.5" fontWeight="600">Ramp-up window</text></g>
                      </g>
                    )}
                    {partialFrom >= 0 && (
                      <g data-testid="inprogress-band">
                        <rect x={partialFrom > 0 ? (x(partialFrom - 1) + x(partialFrom)) / 2 : x(0)} y={MARGIN.top} width={x(n - 1) + 12 - (partialFrom > 0 ? (x(partialFrom - 1) + x(partialFrom)) / 2 : x(0))} height={plotH} fill="#EEF2FF" fillOpacity="0.55" rx="4" />
                        <g transform={`translate(${Math.min(x(n - 1), width - MARGIN.right - 30)},${MARGIN.top - 12})`}><rect x="-42" y="-11" width="84" height="18" rx="9" fill="#EEF2FF" stroke="#C7D2FE" /><text y="1.5" textAnchor="middle" fill="#4F46E5" fontSize="10.5" fontWeight="600">In progress</text></g>
                      </g>
                    )}
                    {missingFrom >= 0 && (
                      <g data-testid="missing-band">
                        <rect x={missingFrom > 0 ? (x(missingFrom - 1) + x(missingFrom)) / 2 : x(0)} y={MARGIN.top} width={x(n - 1) + 12 - (missingFrom > 0 ? (x(missingFrom - 1) + x(missingFrom)) / 2 : x(0))} height={plotH} fill="#F8FAFC" stroke="#E2E8F0" strokeDasharray="3 3" rx="4" />
                        <text x={(x(missingFrom) + x(n - 1)) / 2} y={MARGIN.top + 14} textAnchor="middle" fill="#94A3B8" fontSize="10.5" fontWeight="600">Not synced yet</text>
                      </g>
                    )}
                    {leadMissing > 0 && (
                      <g data-testid="nodata-band">
                        <rect x={x(0)} y={MARGIN.top} width={(x(leadMissing - 1) + x(leadMissing)) / 2 - x(0)} height={plotH} fill="#F8FAFC" stroke="#E2E8F0" strokeDasharray="3 3" rx="4" />
                        <text x={(x(0) + (x(leadMissing - 1) + x(leadMissing)) / 2) / 2} y={MARGIN.top + 14} textAnchor="middle" fill="#94A3B8" fontSize="10.5" fontWeight="600">No data</text>
                      </g>
                    )}
                    {[0, 0.25, 0.5, 0.75, 1].map((t) => (
                      <g key={t}>
                        <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(yMax * t)} y2={y(yMax * t)} stroke={t === 0 ? "#CBD5E1" : "#E2E8F0"} strokeWidth={t === 0 ? 1.2 : 0.85} />
                        <text x={MARGIN.left - 10} y={y(yMax * t) + 3.5} textAnchor="end" fill="#64748B" fontSize="11">{fmt(yMax * t)}</text>
                      </g>
                    ))}
                    {axis.map((b, i) => i % every === 0 && (
                      <text key={b.key} x={x(i)} y={MARGIN.top + plotH + 22} textAnchor={x(i) + 24 > width ? "end" : "middle"} fill={buckets[i]?.partial && i === n - 1 ? "#4F46E5" : "#64748B"} fontSize="11" fontWeight={buckets[i]?.partial && i === n - 1 ? 600 : 500}>{unit === "month" ? dayLabel(b.key, { month: "short", year: "2-digit" }) : dayLabel(b.key)}</text>
                    ))}
                    {tip !== null && <line x1={x(tip)} x2={x(tip)} y1={MARGIN.top} y2={MARGIN.top + plotH} stroke="#94A3B8" strokeWidth="1.25" strokeDasharray="3 3" pointerEvents="none" />}

                    {mode === "band" && shown.length > 0 && (() => {
                      const per = buckets.map((_, i) => shown.map((p) => p.series[metric]?.[i]).filter((v): v is number => typeof v === "number").sort((a, b) => a - b));
                      const ok = per.map((v) => v.length > 0);
                      const med = per.map((v) => (v.length ? (v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2) : 0));
                      const runs: number[][] = [[]];
                      ok.forEach((good, i) => (good ? runs[runs.length - 1]!.push(i) : runs.push([])));
                      return runs.filter((r) => r.length > 0).map((r, k) => (
                        <g key={k} pointerEvents="none">
                          {r.length > 1 && <polygon fill={`url(#${uid}-band)`} points={[...r.map((i) => `${x(i)},${y(per[i]![per[i]!.length - 1]!)}`), ...[...r].reverse().map((i) => `${x(i)},${y(per[i]![0]!)}`)].join(" ")} />}
                          {r.length > 1 && <polyline fill="none" stroke="#818CF8" strokeWidth="1.5" strokeDasharray="4 4" points={r.map((i) => `${x(i)},${y(med[i]!)}`).join(" ")} />}
                        </g>
                      ));
                    })()}

                    {[...shown].sort((a, b) => Number(focus.has(a.user_id)) - Number(focus.has(b.user_id))).map((p) => {
                      const st = colorOf.get(p.user_id)!;
                      const v = p.series[metric] ?? [];
                      const focused = focus.has(p.user_id);
                      const dim = dimOthers && !focused;
                      const w = dimOthers ? (focused ? 3.2 : 1.6) : 2.2;
                      const segs = v.flatMap((val, i) => {
                        const next = v[i + 1];
                        if (val === null || next === null || next === undefined) return [];
                        return [{ i, dashed: !!(i + 1 === buckets.length - 1 && buckets[i + 1]?.partial && !buckets[i + 1]?.missing) }];
                      });
                      return (
                        <g key={p.user_id} data-person={p.user_id} opacity={dim ? (mode === "band" ? 0.12 : 0.16) : 1} className="transition-opacity duration-200" onPointerEnter={() => setHover(p.user_id)} onPointerLeave={() => setHover(null)}>
                          {segs.map(({ i }) => <line key={`h${i}`} x1={x(i)} y1={y(v[i]!)} x2={x(i + 1)} y2={y(v[i + 1]!)} stroke="transparent" strokeWidth="14" />)}
                          {segs.map(({ i, dashed }) => <line key={i} x1={x(i)} y1={y(v[i]!)} x2={x(i + 1)} y2={y(v[i + 1]!)} stroke={st.color} strokeWidth={w} strokeLinecap="round" strokeDasharray={dashed ? "4.5 4.5" : st.dash} />)}
                          {v.map((val, i) => val !== null && (
                            <circle key={i} cx={x(i)} cy={y(val)} r={(buckets[i]?.partial ? 4.2 : 3.4) * (focused && dimOthers ? 1.25 : 1)} fill={buckets[i]?.partial ? "#fff" : st.color} stroke={buckets[i]?.partial ? st.color : "#fff"} strokeWidth={buckets[i]?.partial ? 2.2 : 1.5} opacity={buckets[i]?.warmup ? 0.85 : 1} />
                          ))}
                        </g>
                      );
                    })}
                  </svg>

                  {tip !== null && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="trendline-tooltip"
                      data-locked={locked !== null}
                      className={`absolute z-20 w-64 rounded-xl border bg-white/95 p-3.5 text-xs shadow-xl backdrop-blur-md sm:w-72 ${locked !== null ? "pointer-events-auto border-indigo-300 ring-2 ring-indigo-200/60" : "pointer-events-none border-slate-200"}`}
                      style={{ top: Math.min(tipY, height - 120), ...(x(tip) > width / 2 ? { right: `${((width - x(tip)) / width) * 100 + 2}%` } : { left: `${(x(tip) / width) * 100 + 2}%` }) }}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <span className="text-xs font-semibold text-slate-900">{unit === "month" ? dayLabel(axis[tip]!.key, { month: "long", year: "numeric" }) : `Week of ${dayLabel(axis[tip]!.key)}`}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${stateOf(tip) === "Complete" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : stateOf(tip) === "In progress" ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-slate-100 text-slate-600"}`}>{stateOf(tip)}</span>
                      </div>
                      <div ref={listRef} tabIndex={locked !== null ? 0 : -1} aria-label={`${meta.label} for ${tipRows.length} people`} className="max-h-[min(14rem,45vh)] divide-y divide-slate-50 overflow-y-auto overscroll-contain focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50">
                        {tipRows.map(({ p, v }) => (
                          <div key={p.user_id} className={`flex items-center justify-between py-1 ${hover === p.user_id ? "font-semibold text-slate-900" : "text-slate-700"}`}>
                            <span className="flex min-w-0 items-center gap-2 pr-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorOf.get(p.user_id)!.color }} /><span className="truncate">{p.name}</span></span>
                            <span className="shrink-0 font-semibold tabular-nums text-slate-900">{v === null ? <span className="font-normal text-slate-400">no data</span> : <>{fmt(v)} <span className="font-normal text-slate-400">{meta.unit}</span></>}</span>
                          </div>
                        ))}
                      </div>
                      <p className="mt-2 border-t border-slate-100 pt-2 text-[10px] text-slate-400">
                        {locked !== null ? "Locked: scroll the list. Click the chart or press Esc to release." : tipRows.length > 6 ? "Scroll to see everyone · click to lock this week" : "Click to lock this week"}
                      </p>
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
                  <span>Showing <strong className="font-semibold text-slate-700">{shown.length} of {people.length}</strong> {noun.many}{custom === null && people.length > TOP_N ? ` (top ${TOP_N} by ${meta.label.toLowerCase()})` : ""}</span>
                  <span className="text-slate-400">Click up to {MAX_PINNED} {noun.many} in the roster to compare side by side</span>
                </div>
              </div>

              {/* Roster */}
              <aside className="flex flex-col bg-slate-50/40 xl:col-span-4">
                <div className="border-b border-slate-200 bg-white p-4 sm:p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-slate-900">{noun.list}</h4>
                    <div className="flex items-center gap-1.5">
                      {([["top", `Top ${Math.min(TOP_N, people.length)}`, custom === null], ["all", `All (${people.length})`, custom !== null && custom.size === people.length]] as const).map(([k, label, on]) => (
                        <button key={k} type="button" aria-pressed={on} onClick={() => { setCustom(k === "top" ? null : new Set(people.map((p) => p.user_id))); setPinned([]); }} className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${on ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>{label}</button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Filter ${noun.many} by trend`}>
                    {(["all", "rising", "steady", "falling", "na"] as const).filter((f) => f === "all" || counts[f] > 0).map((f) => (
                      <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-full border px-2.5 py-1 text-xs transition-all ${filter === f ? "border-slate-900 bg-slate-900 font-semibold text-white" : "border-slate-200 bg-white font-medium text-slate-600 hover:bg-slate-50"}`}>
                        {f === "all" ? "All" : TREND_UI[f].label} <span className={filter === f ? "text-slate-300" : "text-slate-500"}>{counts[f]}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <ul aria-label="Legend" className="max-h-[430px] flex-1 divide-y divide-slate-100 overflow-y-auto bg-white" onPointerLeave={() => setHover(null)}>
                  {filtered.map((p) => {
                    const st = colorOf.get(p.user_id)!;
                    const on = visible.has(p.user_id);
                    const isPinned = pinned.includes(p.user_id);
                    const total = p.table[metric] ?? sum(p.series[metric]);
                    return (
                      <li key={p.user_id} data-roster-id={p.user_id} onPointerEnter={() => setHover(p.user_id)} className={`group flex items-center justify-between gap-2.5 px-4 py-3 transition-colors sm:px-5 ${isPinned ? "bg-indigo-50/70" : hover === p.user_id ? "bg-slate-100/80" : ""} ${on ? "" : "opacity-55"}`}>
                        <div className="flex min-w-0 items-center gap-2.5">
                          <button type="button" aria-pressed={on} aria-label={`${on ? "Hide" : "Show"} ${p.name} on the chart`} onClick={() => toggleVisible(p.user_id)} className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${on ? "border-transparent text-white" : "border-slate-300 bg-white hover:border-slate-400"}`} style={on ? { backgroundColor: st.color } : undefined}>
                            {on && <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="20 6 9 17 4 12" /></svg>}
                          </button>
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold" style={{ backgroundColor: `${st.color}14`, color: st.color, borderColor: `${st.color}30` }} aria-hidden>{initials(p.name)}</span>
                          <button type="button" aria-pressed={isPinned} onClick={() => togglePin(p.user_id)} onFocus={() => setHover(p.user_id)} onBlur={() => setHover(null)} title={isPinned ? "Unpin" : "Pin to compare"} className="min-w-0 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40">
                            <span className="flex items-center gap-1.5"><span className="truncate text-[13px] font-medium text-slate-900">{p.name}</span>{isPinned && <span className="rounded bg-indigo-100 px-1.5 text-[10px] font-semibold text-indigo-700">Pinned</span>}</span>
                            <span className="mt-0.5 flex items-center gap-2" title={p.trend[metric]?.reason ?? `Last ${TREND_RULE[unit].recent} complete ${unit}(s) average ${fmt(p.trend[metric]?.recent)} against ${fmt(p.trend[metric]?.baseline)} before`}><TrendBadge dir={dirOf(p)} />{p.members !== undefined && <span className="text-[11px] text-slate-500">{p.members} {p.members === 1 ? "person" : "people"}</span>}</span>
                          </button>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="hidden opacity-85 transition-opacity group-hover:opacity-100 sm:block"><Sparkline values={p.series[metric] ?? []} color={st.color} buckets={buckets} /></span>
                          <span className="min-w-[64px] text-right tabular-nums" title="The figure in the table above"><span className="text-[13px] font-semibold text-slate-900">{fmt(total)}</span> <span className="text-[11px] font-normal text-slate-500">{meta.unit}</span></span>
                        </div>
                      </li>
                    );
                  })}
                  {filtered.length === 0 && <li className="px-5 py-6 text-center text-xs text-slate-500">Nobody is {filter === "na" ? "N/A" : filter} for this metric.</li>}
                </ul>
              </aside>
            </div>
          )}

          {data && people.length > 0 && (
            <div className="border-t border-slate-200 bg-slate-50/70">
              <button type="button" onClick={() => setTableOpen((v) => !v)} aria-expanded={tableOpen} className="flex w-full items-center justify-between px-5 py-3.5 text-left transition-colors hover:bg-slate-100/70 sm:px-7">
                <span className="flex items-center gap-2.5">
                  <svg className={`h-4 w-4 text-slate-500 transition-transform ${tableOpen ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="9 18 15 12 9 6" /></svg>
                  <span className="text-sm font-semibold text-slate-800">Weekly breakdown data table</span>
                  <span className="hidden text-xs text-slate-500 sm:inline">Sortable view of all {people.length} {noun.many}</span>
                </span>
                <span className="text-xs font-medium text-indigo-600">{tableOpen ? "Collapse table" : "Expand table"}</span>
              </button>
              {tableOpen && (
                <div className="overflow-x-auto border-t border-slate-200 bg-white">
                  <table className="w-full border-collapse text-left text-xs">
                    <caption className="sr-only">{meta.label} per {unit}</caption>
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/90 text-slate-500">
                        {sortHeader("name", noun.col)}
                        {sortHeader("trend", "Trend")}
                        {buckets.map((b, i) => (
                          <th key={b.key} scope="col" className={`px-2.5 py-3 text-right font-medium ${b.warmup ? "bg-slate-100/70" : ""} ${b.partial && !b.missing ? "text-indigo-600" : ""}`}>
                            {unit === "month" ? dayLabel(b.key, { month: "short", year: "2-digit" }) : dayLabel(b.key)}
                            {stateOf(i) !== "Complete" && <span className="block text-[10px] font-normal text-slate-400">{stateOf(i)}</span>}
                          </th>
                        ))}
                        {sortHeader("total", "Total (table)")}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {sortedForTable.map((p) => (
                        <tr key={p.user_id} className="transition-colors hover:bg-slate-50/90">
                          <th scope="row" className="whitespace-nowrap px-3 py-2.5 font-medium text-slate-900"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorOf.get(p.user_id)!.color }} />{p.name}</span></th>
                          <td className="whitespace-nowrap px-3 py-2.5"><TrendBadge dir={dirOf(p)} /></td>
                          {(p.series[metric] ?? []).map((v, i) => <td key={i} className={`px-2.5 py-2.5 text-right ${buckets[i]?.warmup ? "bg-slate-50/90 text-slate-400" : buckets[i]?.partial ? "font-medium text-indigo-600" : "text-slate-700"}`}>{v === null ? "–" : fmt(v)}</td>)}
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-slate-900">{fmt(p.table[metric] ?? sum(p.series[metric]))} <span className="font-normal text-slate-400">{meta.unit}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
