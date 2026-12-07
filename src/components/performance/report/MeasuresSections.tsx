"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import LineChart from "@/components/performance/LineChart";
import { JiraKey } from "@/components/performance/report/JiraKey";
import { BUTTON, FIELD, Intro, LABEL, PasteRows, SUBHEAD, TH, TextField, toCount, type SectionProps } from "./fields";
import { LIMITS, openRisks, progressSummary, type DefectTypes, type EpicRef, type RiskRow } from "@/lib/performance/testReportSections";
import { MAX_TREND_DAYS, NO_EPIC_KEY, type DefectTrend, type EpicRow, type Ticket } from "@/lib/performance/testReportDefects";

const todayYmd = () => new Date().toLocaleDateString("en-CA");

/** 6. Test Measures & Progress: planned vs run tests over time, typed or pasted. */
export function ProgressSection({ report, update }: SectionProps) {
  const { points, note } = report.progress;
  const set = (next: typeof points) => update({ progress: { ...report.progress, points: next } });
  const summary = progressSummary(points);
  return (
    <div className="mt-4 space-y-4">
      <Intro>Tests executed against the number planned, over the testing period. Enter a row per reporting date (cumulative totals).</Intro>
      <LineChart
        title="Planned vs run tests"
        series={[
          { name: "Planned", color: "#2563eb", points: points.map((p) => ({ date: p.date, value: p.planned })) },
          { name: "Run", color: "#dc2626", points: points.map((p) => ({ date: p.date, value: p.run })) },
        ]}
      />
      {summary && (
        <p className="text-sm text-slate-600">
          Latest row: <span className="font-medium text-slate-900">{summary.run}</span> tests run of{" "}
          <span className="font-medium text-slate-900">{summary.planned}</span> planned.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th className={TH}>Date</th>
              <th className={`${TH} w-36`}>Planned (cumulative)</th>
              <th className={`${TH} w-36`}>Run (cumulative)</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={i} className="border-b border-slate-100">
                <td className="p-1">
                  <input className={FIELD} type="date" value={p.date} onChange={(e) => set(points.map((r, j) => (j === i ? { ...r, date: e.target.value } : r)))} />
                </td>
                <td className="p-1">
                  <input className={FIELD} type="number" min={0} value={p.planned} onChange={(e) => set(points.map((r, j) => (j === i ? { ...r, planned: toCount(e.target.value) } : r)))} />
                </td>
                <td className="p-1">
                  <input className={FIELD} type="number" min={0} value={p.run} onChange={(e) => set(points.map((r, j) => (j === i ? { ...r, run: toCount(e.target.value) } : r)))} />
                </td>
                <td className="p-1">
                  <button type="button" className={BUTTON} onClick={() => set(points.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={`${BUTTON} mt-2`} onClick={() => set([...points, { date: todayYmd(), planned: 0, run: 0 }])}>
          Add row
        </button>
      </div>
      <PasteRows
        columns={3}
        example={"2026-01-05, 100, 80\n2026-01-12, 220, 190"}
        onRows={(rows) => set([...points, ...rows.map(([date, planned, run]) => ({ date, planned: toCount(planned), run: toCount(run) }))])}
      />
      <TextField label="Commentary" value={note} onChange={(v) => update({ progress: { ...report.progress, note: v } })} placeholder="e.g. the initial plan was 750 tests; by release 840 had been run." />
    </div>
  );
}

type TrendData = {
  trend: DefectTrend;
  epics: EpicRow[];
  emptyEpics: string[];
  range: { start: string; end: string; clamped: boolean };
  scope: "epics" | "project";
  typeNames: string[];
  totalItems: number;
  tickets: Ticket[];
};
type TrendState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | ({ kind: "ready" } & TrendData);
type EpicHit = { key: string; summary: string; children: number };

const TYPE_OPTIONS: { value: DefectTypes; label: string }[] = [
  { value: "both", label: "Bugs and defects" },
  { value: "bug", label: "Bugs only" },
  { value: "defect", label: "Defects only" },
];
const EPIC_ROWS_SHOWN = 25;

/** Search epics by key or title and pick several; the chosen ones are the scope of the defect trend. */
function EpicPicker({ chosen, onChange, jiraBaseUrl }: { chosen: EpicRef[]; onChange: (epics: EpicRef[]) => void; jiraBaseUrl: string | null }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<EpicHit[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const request = useRef(0);
  const full = chosen.length >= LIMITS.epicCount;

  const term = q.trim();
  const searching = term.length >= 2;
  useEffect(() => {
    if (term.length < 2) {
      request.current += 1; // drop anything still in flight for an older, longer query
      return;
    }
    const mine = ++request.current;
    const timer = window.setTimeout(async () => {
      setState("loading");
      try {
        const res = await fetch(`/api/qa/test-report-completion/epics?${new URLSearchParams({ q: term })}`);
        const json = await res.json();
        if (mine !== request.current) return;
        if (res.ok && json.success) {
          setHits(json.epics);
          setState("idle");
        } else setState("error");
      } catch {
        if (mine === request.current) setState("error");
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [term]);

  const pickable = (searching ? hits : []).filter((h) => !chosen.some((c) => c.key === h.key));
  return (
    <div className="space-y-2">
      <span className={LABEL}>Epics in scope</span>
      {chosen.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {chosen.map((epic) => (
            <li key={epic.key} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-300 bg-slate-50 py-0.5 pl-3 pr-1 text-xs text-slate-800">
              <span className="truncate">
                <JiraKey base={jiraBaseUrl} issueKey={epic.key} className="font-semibold" />
                {epic.summary ? ` · ${epic.summary}` : ""}
              </span>
              <button
                type="button"
                aria-label={`Remove ${epic.key}`}
                className="rounded-full px-1.5 py-0.5 text-slate-500 hover:bg-slate-200"
                onClick={() => onChange(chosen.filter((c) => c.key !== epic.key))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-500">None picked: the whole Jira project is counted. Search below to limit the report to specific epics.</p>
      )}
      <input
        className={FIELD}
        value={q}
        disabled={full}
        placeholder={full ? `Up to ${LIMITS.epicCount} epics` : "Search epics by key or title, e.g. ABC-123 or Checkout"}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search epics"
      />
      {searching && state === "loading" && <p className="text-xs text-slate-500">Searching…</p>}
      {searching && state === "error" && <p className="text-xs text-red-600">Search failed. Try again.</p>}
      {searching && state === "idle" && hits.length === 0 && <p className="text-xs text-slate-500">No epics match.</p>}
      {pickable.length > 0 && (
        <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white">
          {pickable.map((hit) => (
            <li key={hit.key}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
                onClick={() => {
                  onChange([...chosen, { key: hit.key, summary: hit.summary }]);
                  setQ("");
                  setHits([]);
                }}
              >
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-slate-900">{hit.key}</span>
                  <span className="text-slate-600"> · {hit.summary || "No title"}</span>
                </span>
                <span className="shrink-0 text-xs tabular-nums text-slate-400">{hit.children} items</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 7. Defect Trend & Analysis: bugs and defects under the chosen epics (or the whole project), from the synced Jira data. */
export function DefectsSection({ report, update, projectKey, savedDocument, jiraBaseUrl }: SectionProps & { projectKey: string | null; savedDocument: boolean; jiraBaseUrl: string | null }) {
  const { start, end, note, types, epics } = report.defects;
  const set = (patch: Partial<typeof report.defects>) => update({ defects: { ...report.defects, ...patch } });
  const [state, setState] = useState<TrendState>({ kind: "idle" });
  const [showAllEpics, setShowAllEpics] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const request = useRef(0);
  const canLoad = epics.length > 0 || Boolean(projectKey);

  const load = useCallback(async () => {
    if (epics.length === 0 && !projectKey) return;
    const mine = ++request.current;
    setState({ kind: "loading" });
    const query = new URLSearchParams({ types });
    if (epics.length > 0) query.set("epics", epics.map((e) => e.key).join(","));
    else if (projectKey) query.set("project_key", projectKey);
    if (start) query.set("start", start);
    if (end) query.set("end", end);
    try {
      const res = await fetch(`/api/qa/test-report-completion/defect-trend?${query}`);
      const json = await res.json();
      if (mine !== request.current) return;
      setState(res.ok && json.success ? { kind: "ready", ...json } : { kind: "error", message: json.message ?? "Failed to load." });
    } catch {
      if (mine === request.current) setState({ kind: "error", message: "Network error. Please try again." });
    }
  }, [epics, projectKey, types, start, end]);

  // A report opened with a saved scope shows its chart straight away.
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (loadedOnce.current || !savedDocument || !(epics.length > 0 || (start && end))) return;
    loadedOnce.current = true;
    void load();
  }, [savedDocument, epics.length, start, end, load]);

  const ready = state.kind === "ready" ? state : null;
  const shownEpics = ready ? (showAllEpics ? ready.epics : ready.epics.slice(0, EPIC_ROWS_SHOWN)) : [];
  const scopeLabel = epics.length > 0 ? `${epics.length} ${epics.length === 1 ? "epic" : "epics"}` : projectKey ? `all of ${projectKey}` : "the whole project";

  return (
    <div className="mt-4 space-y-4">
      <Intro>
        Bugs and defects in Jira under the epics you pick, counted from the synced data. A defect sub-task counts under the epic of its parent story, task or test
        execution. Pick several epics to make a bigger report.
      </Intro>
      <EpicPicker chosen={epics} onChange={(next) => set({ epics: next })} jiraBaseUrl={jiraBaseUrl} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className={LABEL}>Count</span>
          <select className={`${FIELD} w-48`} value={types} onChange={(e) => set({ types: e.target.value as DefectTypes })}>
            {TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className={LABEL}>From (optional)</span>
          <input className={`${FIELD} w-44`} type="date" value={start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className={LABEL}>To (optional)</span>
          <input className={`${FIELD} w-44`} type="date" value={end} onChange={(e) => set({ end: e.target.value })} />
        </label>
        <button type="button" className={BUTTON} disabled={!canLoad || state.kind === "loading"} onClick={load}>
          {state.kind === "loading" ? "Loading…" : `Load ${scopeLabel} from Jira`}
        </button>
      </div>
      <p className="text-xs text-slate-500">Leave the dates blank to start at the earliest item and end today.</p>
      {!canLoad && <p className="text-xs text-slate-500">Pick at least one epic, or save Scope with a project key first.</p>}
      {state.kind === "error" && <p className="text-sm text-red-600">{state.message}</p>}
      {ready && (
        <div className="space-y-4">
          {ready.emptyEpics.length > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Nothing found under {ready.emptyEpics.join(", ")} for these types.
            </p>
          )}
          {ready.range.clamped && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              The earliest item is older than {MAX_TREND_DAYS} days, so the chart starts at {ready.range.start}. Items from before that count as already open or closed.
            </p>
          )}
          {ready.totalItems === 0 ? (
            <p className="text-sm text-slate-500">No bugs or defects found in this scope.</p>
          ) : (
            <>
              <LineChart
                title="Bugs and defects opened, closed and still open"
                series={[
                  { name: "Opened (cumulative)", color: "#2563eb", points: ready.trend.points.map((p) => ({ date: p.date, value: p.opened })) },
                  { name: "Closed (cumulative)", color: "#16a34a", points: ready.trend.points.map((p) => ({ date: p.date, value: p.closed })) },
                  { name: "Open", color: "#dc2626", points: ready.trend.points.map((p) => ({ date: p.date, value: p.open })) },
                ]}
              />
              <dl className="grid gap-3 sm:grid-cols-4">
                {[
                  ["Opened", ready.trend.totalOpened],
                  ["Closed", ready.trend.totalClosed],
                  ["Still open at the end", ready.trend.stillOpen],
                  ["Peak open", `${ready.trend.maxOpen.value} on ${ready.trend.maxOpen.date}`],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-slate-200 px-3 py-2">
                    <dt className={LABEL}>{label}</dt>
                    <dd className="mt-1 text-base font-semibold tabular-nums text-slate-900">{value}</dd>
                  </div>
                ))}
              </dl>
              {ready.trend.openBySeverity.length > 0 && (
                <p className="text-sm text-slate-600">
                  Still open by severity:{" "}
                  {ready.trend.openBySeverity.map((sv, i) => (
                    <span key={sv.severity}>
                      {i > 0 && ", "}
                      <span className="font-medium text-slate-900">{sv.count}</span> {sv.severity}
                    </span>
                  ))}
                  .
                </p>
              )}
              <div className="space-y-2">
                <h3 className={SUBHEAD}>By epic</h3>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50">
                        <th className={TH}>Epic</th>
                        <th className={`${TH} text-right`}>Bugs</th>
                        <th className={`${TH} text-right`}>Defects</th>
                        <th className={`${TH} text-right`}>Total</th>
                        <th className={`${TH} text-right`}>Closed</th>
                        <th className={`${TH} text-right`}>Still open</th>
                        <th className={`${TH} text-right`}>% closed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownEpics.map((row) => {
                        const isOpen = expanded.includes(row.key);
                        const tickets = ready.tickets.filter((t) => (t.epicKey ?? NO_EPIC_KEY) === row.key);
                        const name = row.label.endsWith(`(${row.key})`) ? row.label.slice(0, -(row.key.length + 3)).trim() : row.noEpic ? row.label : "";
                        return (
                          <Fragment key={row.key}>
                            <tr className="border-b border-slate-100">
                              <td className="max-w-[28rem] px-2 py-1.5">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    aria-label={`${isOpen ? "Hide" : "Show"} tickets for ${row.label}`}
                                    className="shrink-0 rounded px-1 text-slate-500 hover:bg-slate-100"
                                    onClick={() => setExpanded((list) => (list.includes(row.key) ? list.filter((k) => k !== row.key) : [...list, row.key]))}
                                  >
                                    {isOpen ? "▾" : "▸"}
                                  </button>
                                  <span className={`min-w-0 truncate ${row.noEpic ? "text-slate-500" : "text-slate-900"}`} title={row.label}>
                                    {row.noEpic ? row.label : <JiraKey base={jiraBaseUrl} issueKey={row.key} className="font-medium" />}
                                    {!row.noEpic && name ? ` · ${name}` : ""}
                                  </span>
                                </div>
                              </td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{row.bugs}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{row.defects}</td>
                              <td className="px-2 py-1.5 text-right font-medium tabular-nums">{row.total}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{row.closed}</td>
                              <td className={`px-2 py-1.5 text-right tabular-nums ${row.open > 0 ? "font-semibold text-red-600" : "text-slate-500"}`}>{row.open}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{row.closedPct === null ? "—" : `${row.closedPct}%`}</td>
                            </tr>
                            {isOpen && (
                              <tr className="border-b border-slate-100 bg-slate-50/60">
                                <td colSpan={7} className="px-4 py-2">
                                  {tickets.length === 0 ? (
                                    <p className="text-xs text-slate-500">No tickets to list.</p>
                                  ) : (
                                    <>
                                      <ul className="divide-y divide-slate-100">
                                        {tickets.map((t) => (
                                          <li key={t.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1 text-sm">
                                            <JiraKey base={jiraBaseUrl} issueKey={t.key} className="shrink-0 font-medium tabular-nums" />
                                            <span className={`min-w-0 flex-1 truncate ${t.closed ? "text-slate-500" : "text-slate-800"}`} title={t.summary}>
                                              {t.summary || "No title"}
                                            </span>
                                            <span className="shrink-0 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600">
                                              {t.kind === "bug" ? "Bug" : "Defect"}
                                            </span>
                                            {t.severity && <span className="shrink-0 text-xs text-slate-500">{t.severity}</span>}
                                            <span className={`shrink-0 text-xs ${t.closed ? "text-emerald-700" : "text-red-600"}`}>{t.status || (t.closed ? "Closed" : "Open")}</span>
                                          </li>
                                        ))}
                                      </ul>
                                      {tickets.length < row.total && (
                                        <p className="mt-1 text-xs text-slate-500">
                                          Showing {tickets.length} of {row.total}: still-open first, then the newest.
                                        </p>
                                      )}
                                    </>
                                  )}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {ready.epics.length > EPIC_ROWS_SHOWN && (
                  <button type="button" className={BUTTON} onClick={() => setShowAllEpics((v) => !v)}>
                    {showAllEpics ? "Show fewer" : `Show all ${ready.epics.length} epics`}
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Counted from {ready.totalItems} Jira {ready.totalItems === 1 ? "issue" : "issues"} of type {ready.typeNames.join(", ")}, {ready.range.start} to {ready.range.end}. An
                item is closed on its resolution date. The chart and table are live; only the scope, dates and analysis are saved with the report.
              </p>
            </>
          )}
        </div>
      )}
      <TextField label="Analysis" value={note} onChange={(v) => set({ note: v })} placeholder="e.g. open defects peaked in early January; on release 11 were open, none critical." />
    </div>
  );
}

function RiskTable({ title, rows, onChange, idPlaceholder }: { title: string; rows: RiskRow[]; onChange: (rows: RiskRow[]) => void; idPlaceholder: string }) {
  return (
    <div className="space-y-2">
      <h3 className={SUBHEAD}>{title}</h3>
      {rows.length > 0 && (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th className={`${TH} w-28`}>Id</th>
              <th className={TH}>Product risk</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-b border-slate-100 align-top">
                <td className="p-1">
                  <input className={FIELD} value={row.id} maxLength={20} placeholder={idPlaceholder} onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, id: e.target.value } : r)))} />
                </td>
                <td className="p-1">
                  <input className={FIELD} value={row.risk} maxLength={500} onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, risk: e.target.value } : r)))} />
                </td>
                <td className="p-1">
                  <button type="button" className={BUTTON} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className={BUTTON} disabled={rows.length >= 50} onClick={() => onChange([...rows, { id: "", risk: "" }])}>
        Add risk
      </button>
    </div>
  );
}

/** 8. Risk Trend & Residual Risks: open risks by level over time, and what is still open or new at release. */
export function RisksSection({ report, update }: SectionProps) {
  const { points, note, residual, added, clientNote } = report.risks;
  const set = (patch: Partial<typeof report.risks>) => update({ risks: { ...report.risks, ...patch } });
  const setPoints = (next: typeof points) => set({ points: next });
  const level = (i: number, key: "high" | "medium" | "low", value: string) =>
    setPoints(points.map((r, j) => (j === i ? { ...r, [key]: toCount(value) } : r)));
  return (
    <div className="mt-4 space-y-6">
      <div className="space-y-4">
        <Intro>Risks still open on each reporting date, split by level. Total open is the sum of the three.</Intro>
        <LineChart
          title="Risk trend"
          series={[
            { name: "Risks open", color: "#475569", points: points.map((p) => ({ date: p.date, value: openRisks(p) })) },
            { name: "High", color: "#dc2626", points: points.map((p) => ({ date: p.date, value: p.high })) },
            { name: "Medium", color: "#d97706", points: points.map((p) => ({ date: p.date, value: p.medium })) },
            { name: "Low", color: "#2563eb", points: points.map((p) => ({ date: p.date, value: p.low })) },
          ]}
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-slate-200">
                <th className={TH}>Date</th>
                <th className={`${TH} w-28`}>High open</th>
                <th className={`${TH} w-28`}>Medium open</th>
                <th className={`${TH} w-28`}>Low open</th>
                <th className={`${TH} w-20`}>Total</th>
                <th className={TH} />
              </tr>
            </thead>
            <tbody>
              {points.map((p, i) => (
                <tr key={i} className="border-b border-slate-100">
                  <td className="p-1">
                    <input className={FIELD} type="date" value={p.date} onChange={(e) => setPoints(points.map((r, j) => (j === i ? { ...r, date: e.target.value } : r)))} />
                  </td>
                  {(["high", "medium", "low"] as const).map((key) => (
                    <td key={key} className="p-1">
                      <input className={FIELD} type="number" min={0} value={p[key]} onChange={(e) => level(i, key, e.target.value)} />
                    </td>
                  ))}
                  <td className="px-2 tabular-nums text-slate-700">{openRisks(p)}</td>
                  <td className="p-1">
                    <button type="button" className={BUTTON} onClick={() => setPoints(points.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className={`${BUTTON} mt-2`} onClick={() => setPoints([...points, { date: todayYmd(), high: 0, medium: 0, low: 0 }])}>
            Add row
          </button>
        </div>
        <PasteRows
          columns={4}
          example={"2026-01-05, 2, 5, 8\n2026-01-12, 1, 4, 6"}
          onRows={(rows) => setPoints([...points, ...rows.map(([date, high, medium, low]) => ({ date, high: toCount(high), medium: toCount(medium), low: toCount(low) }))])}
        />
        <TextField label="Risk trend commentary" value={note} onChange={(v) => set({ note: v })} placeholder="e.g. on release there were no high-level risks open, two medium and eight low." />
      </div>
      <RiskTable title="Residual risks (still open at release)" rows={residual} onChange={(rows) => set({ residual: rows })} idPlaceholder="R10" />
      <RiskTable title="New risks (raised during testing)" rows={added} onChange={(rows) => set({ added: rows })} idPlaceholder="NR1" />
      <TextField label="Stakeholder note on residual risks" value={clientNote} onChange={(v) => set({ clientNote: v })} rows={3} placeholder="e.g. the client is aware of these risks and will wait for feedback from actual use." />
    </div>
  );
}
