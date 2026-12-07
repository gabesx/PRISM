"use client";

import { useId, useMemo, useState } from "react";
import WorkloadTrendChart, { type ChartSeries } from "@/components/performance/WorkloadTrendChart";
import type { EffortRules } from "@/lib/performance/capacityEffort";
import type { ProgressView, ProjectRow } from "@/lib/performance/workloadAnalysis";
import type { MemberFigures } from "@/lib/performance/workloadProjects";
import { BAND_TEXT, MONTH_NAMES, OVER_CAPACITY_PCT, STATUS_TEXT, TREND_RULE, UNDER_CAPACITY_PCT, bandOf, buildTrend, type EngineerSummary, type EngineerTrend, type TrendDirection } from "@/lib/performance/workloadTrend";

/** Okabe-Ito based, colour-blind safe on white. Beyond ten engineers the colours repeat with a different dash, so a line is never told apart by colour alone. */
const PALETTE = ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#B8860B", "#56B4E9", "#7B3FA0", "#8C564B", "#4D4D4D", "#2F7D32"];
const DASHES = ["", "7 4", "2 3", "10 3 2 3"];
const MAX_DEFAULT_LINES = 12;
const TOP_DEFAULT = 8;
export const TEAM_ID = "team";

const pctText = (n: number | null): string => (n === null ? "N/A" : `${n}%`);
const monthText = (m: number): string => MONTH_NAMES[m - 1].slice(0, 3);

const TREND_TEXT: Record<TrendDirection, string> = { increasing: "Increasing", decreasing: "Decreasing", stable: "Stable", insufficient: "Insufficient data" };
const TREND_MARK: Record<TrendDirection, string> = { increasing: "▲", decreasing: "▼", stable: "▬", insufficient: "–" };

type SortKey = "name" | "avg" | "peak" | "lowest" | "over" | "available" | "trend" | "coverage";
const COLUMNS: { key: SortKey; label: string; numeric: boolean; title: string }[] = [
  { key: "name", label: "Engineer", numeric: false, title: "Engineer (and squad)" },
  { key: "avg", label: "Average", numeric: true, title: "Mean of the monthly utilization of the complete months with a figure. N/A months are left out, not counted as 0%." },
  { key: "peak", label: "Peak month", numeric: true, title: "The complete month with the highest utilization." },
  { key: "lowest", label: "Lowest month", numeric: true, title: "The complete month with the lowest utilization." },
  { key: "over", label: `Months > ${OVER_CAPACITY_PCT}%`, numeric: true, title: `Complete months above ${OVER_CAPACITY_PCT}% of available project capacity.` },
  { key: "available", label: "Months with capacity left", numeric: true, title: `Complete months at or below ${OVER_CAPACITY_PCT}%: the recorded time left some available capacity.` },
  { key: "trend", label: "Trend", numeric: true, title: `Slope of a least-squares line through the monthly figures, in percentage points per month. Named only with at least ${TREND_RULE.minMonths} months, a slope of at least ${TREND_RULE.minSlopePp} pp per month and R² of at least ${TREND_RULE.minR2}; otherwise Stable.` },
  { key: "coverage", label: "Data coverage", numeric: true, title: "Complete months with a figure / complete months the engineer was employed. Months with unknown status history, no capacity or no issues in scope are not covered." },
];

function sortValue(r: EngineerSummary, key: SortKey): number | string | null {
  switch (key) {
    case "name": return r.name.toLowerCase();
    case "avg": return r.avgPct;
    case "peak": return r.peak?.pct ?? null;
    case "lowest": return r.lowest?.pct ?? null;
    case "over": return r.countedMonths ? r.overMonths : null;
    case "available": return r.countedMonths ? r.availableMonths : null;
    case "trend": return r.trend.slopePp;
    case "coverage": return r.coveragePct;
  }
}

/** Sort rows by a column; rows without a value (N/A) always go last, whichever way the column is sorted. */
export function sortSummaries(rows: ReadonlyArray<EngineerSummary>, key: SortKey, dir: "asc" | "desc"): EngineerSummary[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key);
    const y = sortValue(b, key);
    if (x === null && y === null) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
    return c !== 0 ? c * sign : a.name.localeCompare(b.name);
  });
}

export type TrendSectionProps = {
  year: number;
  today: string;
  members: MemberFigures[];
  /** Every engineer the tribe / squad selection offers, by name: colours follow this order so a line keeps its colour when the filters change. */
  rosterIds: number[];
  rows: ProjectRow[];
  holidays: string[];
  view: ProgressView;
  rules: EffortRules;
  /** The Project filter (epic names); empty = all projects. Narrows the numerator only. */
  projectKeys: string[];
  scopeLabel: string;
  loading: boolean;
  /** Set the page's working-hours choice to office hours (08:00-17:00): the one-click way out of "elapsed", which cannot be compared with capacity. */
  onUseOfficeHours: () => void;
};

export default function WorkloadTrendSection(p: TrendSectionProps) {
  const headingId = useId();
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "avg", dir: "desc" });
  const [pick, setPick] = useState<{ sig: string; ids: string[] } | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const trend = useMemo(
    () =>
      buildTrend({
        members: p.members.map((m) => ({ id: m.id, name: m.name, squad: m.squad, tribe: m.tribe, firstJoin: m.firstJoin, resignDate: m.resignDate, leaveDates: m.leaveDates })),
        rows: p.rows,
        projectKeys: p.projectKeys,
        view: p.view,
        rules: p.rules,
        year: p.year,
        today: p.today,
        holidays: p.holidays,
      }),
    [p.members, p.rows, p.projectKeys, p.view, p.rules, p.year, p.today, p.holidays]
  );

  const colorIndex = useMemo(() => {
    const order = p.rosterIds.length ? p.rosterIds : p.members.map((m) => m.id);
    return new Map(order.map((id, i) => [id, i]));
  }, [p.rosterIds, p.members]);
  const styleOf = (id: number) => {
    const i = colorIndex.get(id) ?? 0;
    return { color: PALETTE[i % PALETTE.length], dash: DASHES[Math.floor(i / PALETTE.length) % DASHES.length] };
  };

  const withData = trend.engineers.filter((e) => e.summary.countedMonths > 0 || e.cells.some((c) => c.pct !== null));
  // Which lines are drawn: everyone up to MAX_DEFAULT_LINES, otherwise the TOP_DEFAULT highest averages. The user's own choice wins until the set of engineers changes.
  const sig = withData.map((e) => e.member.id).join(",");
  const defaults = useMemo(() => {
    if (withData.length <= MAX_DEFAULT_LINES) return withData.map((e) => String(e.member.id));
    return [...withData].sort((a, b) => (b.summary.avgPct ?? -1) - (a.summary.avgPct ?? -1)).slice(0, TOP_DEFAULT).map((e) => String(e.member.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  const [teamOn, setTeamOn] = useState(true);
  const shown = new Set(pick && pick.sig === sig ? pick.ids : defaults);
  const toggle = (id: string) => {
    const next = new Set(shown);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPick({ sig, ids: [...next] });
  };

  const series: ChartSeries[] = [
    ...withData.filter((e) => shown.has(String(e.member.id))).map((e: EngineerTrend) => ({ id: String(e.member.id), label: e.member.name, ...styleOf(e.member.id), width: 2, cells: e.cells })),
    ...(teamOn && withData.length > 1 ? [{ id: TEAM_ID, label: "Team (capacity-weighted)", color: "#0f172a", dash: "6 3", width: 3, cells: trend.team }] : []),
  ];

  const sorted = sortSummaries(trend.engineers.map((e) => e.summary), sort.key, sort.dir);
  const ins = trend.insights;
  const statusCounts = new Map<string, number>();
  for (const e of trend.engineers) for (const c of e.cells) if (c.pct === null && c.status !== "future" && c.status !== "not_employed") statusCounts.set(STATUS_TEXT[c.status], (statusCounts.get(STATUS_TEXT[c.status]) ?? 0) + 1);

  return (
    <section aria-labelledby={headingId} aria-busy={p.loading} data-testid="workload-trend" className={`space-y-4 rounded-xl bg-white px-4 py-5 shadow-sm sm:px-6 print:hidden ${p.loading ? "opacity-60" : ""}`}>
      <div>
        <h2 id={headingId} className="text-lg font-bold tracking-tight text-slate-900">Workload Trend Analysis</h2>
        <p className="mt-1 text-xs text-slate-500" data-testid="trend-scope">
          {p.year} · {p.scopeLabel} · {trend.engineers.length} {trend.engineers.length === 1 ? "engineer" : "engineers"}
          {p.projectKeys.length > 0 ? ` · project${p.projectKeys.length > 1 ? "s" : ""}: ${p.projectKeys.join(", ")} (capacity unchanged: each % is that project's share of the same available capacity)` : ""}
        </p>
        <p className="mt-1 text-xs text-slate-600">
          Utilization = <strong>observed In Progress hours</strong> ÷ <strong>available project capacity</strong> × 100, per engineer and month. Observed time is how long assigned issues sat in an
          In Progress status, not logged effort and not planned effort.
        </p>
      </div>

      {trend.blocker ? (
        <div role="note" data-testid="trend-blocked" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">N/A: this working-hours choice cannot be compared with capacity.</p>
          <p className="mt-1 text-xs">{trend.blocker}</p>
          {p.view.mode === "elapsed" && (
            <button type="button" onClick={p.onUseOfficeHours} className="mt-2 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400">
              Count in office hours (08:00–17:00)
            </button>
          )}
        </div>
      ) : trend.engineers.length === 0 ? (
        <p role="status" className="rounded-lg bg-slate-50 px-4 py-6 text-center text-sm text-slate-600" data-testid="trend-empty">
          {p.loading ? "Loading…" : "No engineers match the current filters."}
        </p>
      ) : (
        <>
          {withData.length === 0 && (
            <div role="note" data-testid="trend-nodata" className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
              <p className="font-semibold">N/A: no month has a reliable figure for these engineers.</p>
              <ul className="mt-1 list-disc pl-4">
                {[...statusCounts.entries()].map(([k, n]) => (
                  <li key={k}>{k}: {n} engineer-months</li>
                ))}
              </ul>
            </div>
          )}

          {withData.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_15rem]">
              <WorkloadTrendChart series={series} year={p.year} highlightId={hover} label={`Monthly workload utilization, ${p.year}, ${series.length} lines`} />
              <fieldset className="min-w-0">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Show or hide engineers</legend>
                <div className="mb-2 flex flex-wrap gap-1.5 text-xs">
                  <button type="button" onClick={() => setPick({ sig, ids: withData.map((e) => String(e.member.id)) })} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400">Show all</button>
                  <button type="button" onClick={() => setPick({ sig, ids: [] })} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400">Hide all</button>
                  {withData.length > MAX_DEFAULT_LINES && (
                    <button type="button" onClick={() => setPick(null)} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400">Top {TOP_DEFAULT}</button>
                  )}
                </div>
                {withData.length > MAX_DEFAULT_LINES && <p className="mb-1 text-[11px] text-slate-500">Showing the {TOP_DEFAULT} highest averages of {withData.length}; add others below.</p>}
                <ul className="max-h-64 space-y-0.5 overflow-y-auto pr-1" data-testid="trend-legend">
                  {withData.length > 1 && (
                    <li>
                      <button type="button" aria-pressed={teamOn} onClick={() => setTeamOn((v) => !v)} className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 aria-pressed:font-semibold">
                        <svg width="26" height="8" aria-hidden className={teamOn ? "" : "opacity-30"}><line x1="0" x2="26" y1="4" y2="4" stroke="#0f172a" strokeWidth="3" strokeDasharray="6 3" /></svg>
                        <span className={teamOn ? "text-slate-900" : "text-slate-400 line-through"}>Team (capacity-weighted)</span>
                      </button>
                    </li>
                  )}
                  {withData.map((e) => {
                    const id = String(e.member.id);
                    const on = shown.has(id);
                    const st = styleOf(e.member.id);
                    return (
                      <li key={id}>
                        <button
                          type="button"
                          aria-pressed={on}
                          onClick={() => toggle(id)}
                          onMouseEnter={() => setHover(id)}
                          onMouseLeave={() => setHover(null)}
                          onFocus={() => setHover(id)}
                          onBlur={() => setHover(null)}
                          className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                        >
                          <svg width="26" height="8" aria-hidden className={on ? "" : "opacity-30"}><line x1="0" x2="26" y1="4" y2="4" stroke={st.color} strokeWidth="2.5" strokeDasharray={st.dash || undefined} /></svg>
                          <span className={`min-w-0 flex-1 truncate ${on ? "text-slate-900" : "text-slate-400 line-through"}`}>{e.member.name}</span>
                          <span className="tabular-nums text-slate-500">{pctText(e.summary.avgPct)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            Dashed red line: 100% of available project capacity; values above it are shown in full. Hollow marker: {monthText(Number(p.today.slice(5, 7)))} to date, not part of averages or trends. Shaded: not yet observed. A gap is N/A (see the tooltip for why), never 0.
            {withData.length < trend.engineers.length && ` ${trend.engineers.length - withData.length} engineer${trend.engineers.length - withData.length === 1 ? " has" : "s have"} no month with a reliable figure and appear${trend.engineers.length - withData.length === 1 ? "s" : ""} only in the table.`}
          </p>

          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Engineer workload summary table">
            <table className="w-full min-w-[720px] text-sm" data-testid="trend-table">
              <caption className="sr-only">Engineer workload summary for {p.year}, sortable by column</caption>
              <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  {COLUMNS.map((c) => {
                    const active = sort.key === c.key;
                    return (
                      <th key={c.key} scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={`py-1.5 pr-3 font-semibold ${c.numeric ? "text-right" : ""}`} title={c.title}>
                        <button
                          type="button"
                          onClick={() => setSort(active ? { key: c.key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key: c.key, dir: c.key === "name" ? "asc" : "desc" })}
                          className="rounded px-1 font-semibold uppercase tracking-wide hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                          data-sort={c.key}
                        >
                          {c.label} {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100 align-top" data-engineer={r.id}>
                    <th scope="row" className="py-1.5 pr-3 text-left font-medium text-slate-900">
                      <span className="inline-block h-2 w-2 rounded-full align-middle" style={{ background: styleOf(r.id).color }} aria-hidden /> {r.name}
                      {r.squad && <span className="block pl-4 text-[11px] font-normal text-slate-500">{r.squad}</span>}
                    </th>
                    <td className="py-1.5 pr-3 text-right tabular-nums">
                      {r.avgPct === null ? <span title="No complete month with a figure">N/A</span> : <><strong>{r.avgPct}%</strong><span className="block text-[11px] text-slate-500">{BAND_TEXT[bandOf(r.avgPct)]}</span></>}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.peak ? `${monthText(r.peak.month)} · ${r.peak.pct}%` : "N/A"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.lowest ? `${monthText(r.lowest.month)} · ${r.lowest.pct}%` : "N/A"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.countedMonths ? r.overMonths : "N/A"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.countedMonths ? r.availableMonths : "N/A"}</td>
                    <td className="py-1.5 pr-3 text-right" title={r.trend.slopePp === null ? `Needs at least ${TREND_RULE.minMonths} months with a figure` : `Slope ${r.trend.slopePp} pp per month, R² ${r.trend.r2}`}>
                      <span aria-hidden>{TREND_MARK[r.trend.direction]} </span>
                      {TREND_TEXT[r.trend.direction]}
                      {r.trend.direction !== "insufficient" && r.trend.slopePp !== null && <span className="block text-[11px] text-slate-500 tabular-nums">{r.trend.slopePp > 0 ? "+" : ""}{r.trend.slopePp} pp/mo</span>}
                    </td>
                    <td className="py-1.5 text-right tabular-nums" title={`${r.countedMonths} of ${r.eligibleMonths} complete months`}>
                      {r.coveragePct === null ? "N/A" : `${r.coveragePct}%`}
                      <span className="block text-[11px] text-slate-500">{r.countedMonths}/{r.eligibleMonths} months</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div data-testid="trend-insights">
            <h3 className="text-sm font-bold text-slate-900">Workload Distribution Insights</h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Observations from the recorded figures above (complete months only). Recorded utilization says how much In Progress time was recorded against available capacity; it is not a judgement of performance or activity.
            </p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-sm">
              <Insight label="Highest average recorded utilization" value={ins.highestAvg ? `${ins.highestAvg.name} · ${ins.highestAvg.avgPct}%` : "N/A"} sub={ins.highestAvg ? BAND_TEXT[bandOf(ins.highestAvg.avgPct as number)] : "Insufficient data"} />
              <Insight label="Lowest average recorded utilization" value={ins.lowestAvg ? `${ins.lowestAvg.name} · ${ins.lowestAvg.avgPct}%` : "N/A"} sub={ins.lowestAvg ? BAND_TEXT[bandOf(ins.lowestAvg.avgPct as number)] : "Insufficient data"} />
              <Insight label={`Most months above ${OVER_CAPACITY_PCT}%`} value={ins.mostOverMonths ? `${ins.mostOverMonths.name} · ${ins.mostOverMonths.overMonths} of ${ins.mostOverMonths.countedMonths}` : "None"} sub={ins.mostOverMonths ? undefined : "No complete month is above capacity"} />
              <Insight
                label="Largest month-to-month increase"
                value={ins.largestIncrease ? `${ins.largestIncrease.who.name} · +${ins.largestIncrease.pp} pp` : "N/A"}
                sub={ins.largestIncrease ? `${monthText(ins.largestIncrease.fromMonth)} → ${monthText(ins.largestIncrease.toMonth)}` : "Needs two consecutive months with a figure"}
              />
              <Insight
                label="Team distribution (by average)"
                value={`${ins.distribution.above} high · ${ins.distribution.within} within · ${ins.distribution.available} available`}
                sub={`High: above ${OVER_CAPACITY_PCT}%. Within: ${UNDER_CAPACITY_PCT}–${OVER_CAPACITY_PCT}%. Available capacity: below ${UNDER_CAPACITY_PCT}%.${ins.distribution.noData ? ` ${ins.distribution.noData} with insufficient data.` : ""}`}
              />
              {ins.squads.length > 1 && (
                <Insight label="Squads (hours ÷ capacity, complete months)" value={ins.squads.map((s) => `${s.squad} ${pctText(s.pct)}`).join(" · ")} />
              )}
            </dl>
          </div>

          <details className="rounded-lg border border-slate-200 px-4 py-2 text-xs text-slate-600">
            <summary className="cursor-pointer font-semibold text-slate-800">How every figure is calculated, and its limits</summary>
            <div className="mt-2 space-y-2">
              <ul className="list-disc space-y-1 pl-4">
                <li><strong>Monthly utilization</strong>: numerator = de-duplicated In Progress hours of the engineer&rsquo;s issues, clipped to that month, in the page&rsquo;s working-hours mode, recorded leave days left out; denominator = that month&rsquo;s working days (weekdays less public holidays and recorded leave, from First Join to Resign Date or today) × 5 h (8 h less 3 h of meetings). The same arithmetic as the person form&rsquo;s &ldquo;Observed time coverage&rdquo;, cut per month.</li>
                <li><strong>Average / peak / lowest / months above {OVER_CAPACITY_PCT}% / months with capacity left</strong>: over the complete months that have a figure. The current month and future months are excluded; N/A months are never counted as 0%.</li>
                <li><strong>Trend</strong>: least-squares slope of the monthly percentages (percentage points per month), named only when there are ≥ {TREND_RULE.minMonths} months, |slope| ≥ {TREND_RULE.minSlopePp} pp and R² ≥ {TREND_RULE.minR2}; otherwise Stable.</li>
                <li><strong>Data coverage</strong>: complete months with a figure ÷ complete months employed.</li>
                <li><strong>Team line</strong>: summed hours ÷ summed capacity of the engineers shown a figure that month (capacity-weighted).</li>
                <li><strong>Project filter</strong>: only the chosen epics&rsquo; issues feed the numerator; the capacity is the engineer&rsquo;s full capacity, unchanged, so a project&rsquo;s figure is its share of the same capacity and compares with the overall one.</li>
                <li><strong>Engineer, squad and tribe filters</strong> change which engineers are included, here and in the summary above; the Project filter changes the numerator here and the project table below, not the summary&rsquo;s capacity figures.</li>
                <li><strong>N/A, not 0</strong>: no status history (or stale history), no issues in scope, no capacity (all holidays or leave), not employed, or a working-hours choice that cannot be compared with capacity.</li>
                <li><strong>Limits</strong>: only issues created in {p.year} are in scope, so work on older issues is not seen and every figure is a lower bound. In Progress time is not logged effort. Planned effort (story points) is not used here: Jira keeps no planned dates, so it cannot be placed in a month and no allocation is invented.</li>
              </ul>
            </div>
          </details>

          {/* The wrapper clips it: sr-only on a <table> itself does not constrain its width (it overflowed the page on mobile). */}
          <div className="sr-only">
          <table data-testid="trend-data-table">
            <caption>Monthly utilization of the lines shown, {p.year}</caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                {series.map((s) => <th key={s.id} scope="col">{s.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {MONTH_NAMES.map((m, i) => (
                <tr key={m}>
                  <th scope="row">{m}</th>
                  {series.map((s) => {
                    const c = s.cells[i];
                    return <td key={s.id}>{c.pct === null ? `N/A, ${STATUS_TEXT[c.status]}` : `${c.pct}%, ${c.workloadHours} h of ${c.capacityHours} h`}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </section>
  );
}

function Insight({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 font-semibold text-slate-900">{value}</dd>
      {sub && <dd className="text-[11px] text-slate-500">{sub}</dd>}
    </div>
  );
}
