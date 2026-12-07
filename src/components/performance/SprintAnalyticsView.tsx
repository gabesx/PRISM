"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import LineChart, { type LineSeries } from "@/components/performance/LineChart";
import type { Evidence, Kpi, SprintReport, TrendPoint } from "@/lib/performance/sprintAnalytics/metrics";

type SprintItem = { id: number; name: string; state: string; boardId: number | null; startAt: string | null; completeAt: string | null; issues: number };
type Options = { projects: string[]; boards: number[]; squads: string[] };
type Trend = { points: TrendPoint[]; predictability: { value: number | null; sprints: number; note: string } };
type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

const EVIDENCE: Record<Evidence, { label: string; cls: string; help: string }> = {
  observed: { label: "Observed", cls: "border-slate-300 bg-slate-100 text-slate-700", help: "Read directly from Jira as it is now." },
  reconstructed: { label: "Reconstructed", cls: "border-emerald-200 bg-emerald-50 text-emerald-700", help: "Rebuilt from the complete Jira changelog of every issue." },
  inferred: { label: "Inferred", cls: "border-sky-200 bg-sky-50 text-sky-700", help: "Rebuilt from the changelog, but some membership is inferred from issue creation." },
  incomplete: { label: "Incomplete", cls: "border-amber-200 bg-amber-50 text-amber-800", help: "Some issue histories are missing or partial. Figures may be understated." },
  unavailable: { label: "Unavailable", cls: "border-slate-200 bg-white text-slate-500", help: "Not enough history has been captured to compute this." },
};

function EvidenceBadge({ level, note }: { level: Evidence; note?: string }) {
  const e = EVIDENCE[level];
  return (
    <span title={`${e.help}${note ? " " + note : ""}`} className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${e.cls}`}>
      {e.label}
    </span>
  );
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
const num = (v: number | null | undefined) => (v === null || v === undefined ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

function useApi<T>(url: string | null): Load<T> {
  // The result is stored WITH the url it answers: a different url simply reads as "loading", with no setState inside the effect body.
  const [done, setDone] = useState<{ url: string; result: Load<T> } | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || body.success === false) setDone({ url, result: { status: "error", message: res.status === 404 ? "NOT_FOUND" : (body.message ?? "Could not load this.") } });
        else setDone({ url, result: { status: "ok", data: body as T } });
      })
      .catch(() => {
        if (!cancelled) setDone({ url, result: { status: "error", message: "Network error. Please try again." } });
      });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return url !== null && done?.url === url ? done.result : { status: "loading" };
}

function KpiCard({ title, kpi, unit, ratio }: { title: string; kpi: Kpi; unit: "count" | "points"; ratio?: "rate" | "creep" }) {
  const value = ratio === "rate" ? (unit === "count" ? kpi.rateCount : kpi.ratePoints) : ratio === "creep" ? (unit === "count" ? kpi.count : kpi.points) : unit === "count" ? kpi.count : kpi.points;
  const shown = ratio ? pct(value) : num(value);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
        <EvidenceBadge level={kpi.evidence} />
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{kpi.evidence === "unavailable" ? "—" : shown}</div>
      {ratio === "rate" && kpi.evidence !== "unavailable" && <div className="text-xs text-slate-500">{num(unit === "count" ? kpi.count : kpi.points)} delivered</div>}
      <p className="mt-1 text-xs text-slate-500">{kpi.note}</p>
    </div>
  );
}

function Bars({ rows }: { rows: Array<{ label: string; value: number; color: string }> }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2" role="list">
      {rows.map((r) => (
        <li key={r.label} className="flex items-center gap-3 text-sm">
          <span className="w-40 shrink-0 text-slate-600">{r.label}</span>
          <span className="h-4 flex-1 rounded bg-slate-100">
            <span className={`block h-4 rounded ${r.color}`} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="w-12 text-right tabular-nums text-slate-900">{num(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const DELIVERY_LABEL: Record<string, string> = { delivered: "Delivered", cancelled: "Cancelled", not_done: "Not done", ambiguous: "Done, no resolution", unknown: "Unmapped status", unavailable: "Unavailable" };

function Drilldown({ report }: { report: SprintReport }) {
  const [filter, setFilter] = useState<"all" | "committed" | "added" | "removed" | "carry">("all");
  const rows = useMemo(
    () =>
      report.issues.filter((i) =>
        filter === "all" ? true : filter === "committed" ? i.memberAtStart : filter === "added" ? i.addedAfterStart : filter === "removed" ? i.removedBeforeComplete : i.memberAtEnd && i.delivery !== "delivered" && i.delivery !== "cancelled"
      ),
    [report, filter]
  );
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Issue drilldown">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Issues ({rows.length})</h2>
        <div className="flex gap-1 text-xs" role="group" aria-label="Issue filter">
          {(["all", "committed", "added", "removed", "carry"] as const).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-lg border px-2.5 py-1 ${filter === f ? "border-slate-700 bg-slate-800 text-white" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
              {{ all: "All", committed: "Committed", added: "Added", removed: "Removed", carry: "Carry-over" }[f]}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-500">No issues in this view.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2">Issue</th><th className="px-2 py-2">Status at end</th><th className="px-2 py-2">Resolution</th><th className="px-2 py-2 text-right">Points</th><th className="px-2 py-2">Result</th><th className="px-2 py-2">Scope</th><th className="px-2 py-2">History</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((i) => (
                <tr key={i.key}>
                  <td className="px-4 py-1.5"><span className="font-medium text-slate-900">{i.key}</span> <span className="text-slate-500">{i.summary}</span></td>
                  <td className="px-2 py-1.5">{i.status ?? "—"}</td>
                  <td className="px-2 py-1.5">{i.resolution ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(i.points)}</td>
                  <td className="px-2 py-1.5">{DELIVERY_LABEL[i.delivery]}</td>
                  <td className="px-2 py-1.5 text-xs text-slate-600">{[i.memberAtStart && "committed", i.addedAfterStart && "added", i.removedBeforeComplete && "removed"].filter(Boolean).join(", ") || (i.memberAtEnd ? "member" : "—")}</td>
                  <td className="px-2 py-1.5 text-xs text-slate-600">{i.coverage === "complete" ? (i.basis === "creation_inferred" ? "complete · inferred join" : "complete") : <span className="text-amber-700">{i.coverage === "none" ? "not read" : i.coverage}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Completeness({ report }: { report: SprintReport }) {
  const c = report.confidence;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Data completeness">
      <h2 className="text-sm font-semibold text-slate-900">Data completeness</h2>
      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-slate-500">Issues</dt><dd className="font-medium">{c.issues}</dd></div>
        <div><dt className="text-xs text-slate-500">Full history read</dt><dd className="font-medium">{c.coverageComplete} of {c.issues}</dd></div>
        <div><dt className="text-xs text-slate-500">Join inferred from creation</dt><dd className="font-medium">{c.inferredMembership}{c.weakInference > 0 && <span className="text-xs font-normal text-amber-700"> ({c.weakInference} weak)</span>}</dd></div>
        <div><dt className="text-xs text-slate-500">Membership unknown</dt><dd className="font-medium">{c.unknownMembership}</dd></div>
      </dl>
      {c.coveragePartialOrMissing > 0 && <p className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-800">{c.coveragePartialOrMissing} issue histories are partial or missing, so figures marked Incomplete may be understated. Run the history backfill to complete them.</p>}
      {c.unmappedStatuses.length > 0 && <p className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-800">Statuses with no known category (treated as not delivered): {c.unmappedStatuses.join(", ")}.</p>}
      {Object.keys(c.resolutionsSeen).length > 0 && <p className="mt-2 text-xs text-slate-500">Resolutions seen: {Object.entries(c.resolutionsSeen).map(([k, v]) => `${k} (${v})`).join(", ")}.</p>}
    </section>
  );
}

function Method() {
  return (
    <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-sm">
      <summary className="cursor-pointer font-semibold text-slate-900">How these figures are calculated</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><b>Committed</b>: issues that were in the sprint when it started, rebuilt from the Jira changelog (not from today&apos;s membership).</li>
        <li><b>Completion rate</b>: committed issues delivered at completion ÷ (committed − cancelled).</li>
        <li><b>Delivered</b>: status category Done <i>and</i> a resolution that is not Won&apos;t Do, Duplicate, Cancelled or similar, judged at the sprint boundary. Done with no resolution is shown separately and not counted as delivered.</li>
        <li><b>Scope creep</b>: issues added after start ÷ committed. <b>Removed</b>: members after start that were out by completion.</li>
        <li><b>Carry-over</b>: members at completion that are neither delivered nor cancelled.</li>
        <li><b>Burndown</b>: members at each day&apos;s end that are neither delivered nor cancelled. It is drawn only when every issue&apos;s full history was read.</li>
        <li><b>Predictability</b>: 1 − standard deviation of completion rate over the last 3–6 closed sprints.</li>
        <li><b>Story points</b> use the story-points field only; the estimate field is never mixed in. Issues without points are counted and listed as unestimated.</li>
        <li><b>Inferred</b>: Jira records no event for an issue created inside a sprint, so a sprint an issue is in with no event is treated as joined at creation, and labelled as inferred.</li>
      </ul>
    </details>
  );
}

export default function SprintAnalyticsView() {
  const [project, setProject] = useState("");
  const [board, setBoard] = useState("");
  const [squad, setSquad] = useState("");
  const [sprintId, setSprintId] = useState<number | null>(null);
  const [unit, setUnit] = useState<"count" | "points">("count");

  const qs = useCallback(() => {
    const p = new URLSearchParams();
    if (project) p.set("project", project);
    if (board) p.set("board", board);
    if (squad) p.set("squad", squad);
    return p;
  }, [project, board, squad]);

  const listUrl = `/api/performance/sprints?${new URLSearchParams([["view", "list"], ...qs()])}`;
  const list = useApi<{ sprints: SprintItem[]; options: Options; restricted: boolean }>(listUrl);
  const sprints = useMemo(() => (list.status === "ok" ? list.data.sprints : []), [list]);
  // The chosen sprint if it is still in the list, otherwise the newest one: derived, so a filter change never leaves a stale selection.
  const activeId = sprintId !== null && sprints.some((s) => s.id === sprintId) ? sprintId : (sprints[0]?.id ?? null);

  const trend = useApi<Trend>(`/api/performance/sprints?${new URLSearchParams([["view", "trend"], ...qs()])}`);
  const reportUrl = activeId ? `/api/performance/sprints?${new URLSearchParams([["view", "report"], ["sprintId", String(activeId)], ...qs()])}` : null;
  const report = useApi<{ report: SprintReport }>(reportUrl);

  const opts = list.status === "ok" ? list.data.options : { projects: [], boards: [], squads: [] };
  const select = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700";

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Sprint analytics</h1>
          <p className="text-sm text-slate-500">Commitment, scope change, carry-over and burndown, rebuilt from Jira history. Every figure says how well the history supports it.</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filters">
          <select aria-label="Squad" className={select} value={squad} onChange={(e) => setSquad(e.target.value)}><option value="">All squads</option>{opts.squads.map((s) => <option key={s}>{s}</option>)}</select>
          <select aria-label="Project" className={select} value={project} onChange={(e) => setProject(e.target.value)}><option value="">All projects</option>{opts.projects.map((s) => <option key={s}>{s}</option>)}</select>
          <select aria-label="Board" className={select} value={board} onChange={(e) => setBoard(e.target.value)}><option value="">All boards</option>{opts.boards.map((b) => <option key={b} value={b}>Board {b}</option>)}</select>
          <select aria-label="Sprint" className={select} value={activeId ?? ""} onChange={(e) => setSprintId(Number(e.target.value))} disabled={sprints.length === 0}>
            {sprints.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.state}</option>)}
          </select>
          <div className="flex overflow-hidden rounded-lg border border-slate-300 text-sm" role="group" aria-label="Measure">
            {(["count", "points"] as const).map((u) => <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)} className={`px-3 py-1.5 ${unit === u ? "bg-slate-800 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>{u === "count" ? "Issues" : "Story points"}</button>)}
          </div>
        </div>
      </header>

      {list.status === "ok" && list.data.restricted && <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">Showing only the people in your performance visibility. Totals and trends exclude everyone else.</p>}

      {list.status === "loading" && <p className="text-sm text-slate-500" role="status">Loading sprints…</p>}
      {list.status === "error" && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{list.message}</p>}
      {list.status === "ok" && sprints.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
          <p className="font-medium text-slate-800">No sprint history has been captured for this view yet.</p>
          <p className="mt-1">Sprint analytics need Jira sprint metadata and changelog history. An administrator can switch on metadata capture and run the history backfill.</p>
        </div>
      )}

      {report.status === "loading" && activeId !== null && <p className="text-sm text-slate-500" role="status">Loading sprint…</p>}
      {report.status === "error" && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{report.message === "NOT_FOUND" ? "No issues from this sprint are visible to you." : report.message}</p>}

      {report.status === "ok" && (() => {
        const r = report.data.report;
        const u = unit;
        const pick = (k: Kpi) => (u === "count" ? k.count : k.points);
        const burnSeries: LineSeries[] = r.burndown.days.length ? [{ name: u === "count" ? "Remaining issues" : "Remaining points", color: "#0f766e", points: r.burndown.days.map((d) => ({ date: d.date.slice(0, 10), value: u === "count" ? d.remainingCount : d.remainingPoints })) }] : [];
        return (
          <>
            <p className="text-sm text-slate-600">
              {r.sprint.name} · {r.sprint.state} · {day(r.sprint.startAt)} → {day(r.sprint.completeAt ?? r.sprint.endAt)}
              {r.runningSprint && <span className="ml-2 rounded bg-sky-50 px-1.5 py-0.5 text-xs text-sky-700">still running: judged as of now</span>}
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard title="Committed" kpi={r.committed} unit={u} />
              <KpiCard title="Completed (committed)" kpi={r.completedCommitted} unit={u} />
              <KpiCard title="Completion rate" kpi={r.completionRate} unit={u} ratio="rate" />
              <KpiCard title="Added after start" kpi={r.addedAfterStart} unit={u} />
              <KpiCard title="Scope creep" kpi={r.scopeCreep} unit={u} ratio="creep" />
              <KpiCard title="Removed" kpi={r.removed} unit={u} />
              <KpiCard title="Carry-over" kpi={r.carryOver} unit={u} />
              <KpiCard title="Delivered (all)" kpi={r.delivered} unit={u} />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Commitment versus completion">
                <h2 className="mb-3 text-sm font-semibold text-slate-900">Commitment vs completion</h2>
                {r.committed.evidence === "unavailable" ? <p className="text-sm text-slate-500">Unavailable: {r.committed.note}</p> : <Bars rows={[{ label: "Committed", value: pick(r.committed) ?? 0, color: "bg-slate-400" }, { label: "Completed", value: pick(r.completedCommitted) ?? 0, color: "bg-emerald-500" }, { label: "Carry-over", value: pick(r.carryOver) ?? 0, color: "bg-amber-500" }]} />}
              </section>
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Scope change">
                <h2 className="mb-3 text-sm font-semibold text-slate-900">Scope change</h2>
                {r.committed.evidence === "unavailable" ? <p className="text-sm text-slate-500">Unavailable: {r.committed.note}</p> : <Bars rows={[{ label: "Committed at start", value: pick(r.committed) ?? 0, color: "bg-slate-400" }, { label: "Added after start", value: pick(r.addedAfterStart) ?? 0, color: "bg-sky-500" }, { label: "Removed", value: pick(r.removed) ?? 0, color: "bg-rose-400" }]} />}
              </section>
            </div>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Burndown">
              <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-semibold text-slate-900">Burndown</h2><EvidenceBadge level={r.burndown.evidence} /></div>
              {burnSeries.length ? <LineChart title="Burndown" series={burnSeries} /> : <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">{r.burndown.note}</p>}
              {burnSeries.length > 0 && <p className="mt-1 text-xs text-slate-500">{r.burndown.note}</p>}
            </section>

            <Completeness report={r} />
            <Drilldown report={r} />
          </>
        );
      })()}

      {trend.status === "ok" && trend.data.points.length > 0 && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Sprint comparison and trends">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Last closed sprints</h2>
            <span className="text-xs text-slate-500" title={trend.data.predictability.note}>Predictability: <b>{pct(trend.data.predictability.value)}</b> <span className="text-slate-400">({trend.data.predictability.value === null ? trend.data.predictability.note : `${trend.data.predictability.sprints} sprints`})</span></span>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <LineChart title="Completion rate (%)" series={[{ name: "Completion rate", color: "#0f766e", points: trend.data.points.filter((p) => p.completeAt && p.completionRate !== null && p.evidence !== "incomplete" && p.evidence !== "unavailable").map((p) => ({ date: (p.completeAt as string).slice(0, 10), value: Math.round((p.completionRate as number) * 100) })) }]} />
            <LineChart title="Carry-over (issues)" series={[{ name: "Carry-over", color: "#d97706", points: trend.data.points.filter((p) => p.completeAt && p.carryOver !== null && p.evidence !== "unavailable").map((p) => ({ date: (p.completeAt as string).slice(0, 10), value: p.carryOver as number })) }]} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Sprint</th><th className="px-2 py-1 text-right">Committed</th><th className="px-2 py-1 text-right">Completion</th><th className="px-2 py-1 text-right">Scope creep</th><th className="px-2 py-1 text-right">Carry-over</th><th className="px-2 py-1">Evidence</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {trend.data.points.map((p) => (
                  <tr key={p.sprintId}><td className="px-2 py-1">{p.name}</td><td className="px-2 py-1 text-right tabular-nums">{num(p.committed)}</td><td className="px-2 py-1 text-right tabular-nums">{pct(p.completionRate)}</td><td className="px-2 py-1 text-right tabular-nums">{pct(p.scopeCreep)}</td><td className="px-2 py-1 text-right tabular-nums">{num(p.carryOver)}</td><td className="px-2 py-1"><EvidenceBadge level={p.evidence} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">Trend lines leave out sprints whose evidence is Incomplete or Unavailable instead of drawing a misleading point.</p>
        </section>
      )}
      <Method />
    </div>
  );
}
