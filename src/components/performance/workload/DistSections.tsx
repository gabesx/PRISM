"use client";

import { useState } from "react";
import LineChart from "@/components/performance/LineChart";
import { card, DrillButton, hours, num, pct, Section, Table, td, UNKNOWN_BLOCKED, type Dimension, type DistributionView, type OnDrill } from "./distShared";

type Report = DistributionView["report"];
type Row = { name: string; issues: number; points: number; missingPoints: number };

export function SummaryCards({ report, onDrill }: { report: Report; onDrill: OnDrill }) {
  const a = report.active;
  const blockedUnknown = a.blocked.issues === null;
  const items: { title: string; value: string; sub: string; drill?: { dimension: Dimension; label: string } }[] = [
    { title: "Active issues", value: String(a.issues), sub: `${report.scope.cancelledExcluded} cancelled left out` },
    { title: "Story points", value: num(a.points.sum), sub: a.points.missing > 0 ? `${a.points.missing} issues unestimated` : "All issues estimated" },
    { title: "In progress (WIP)", value: String(a.wip.issues), sub: `${num(a.wip.points)} points`, drill: { dimension: "wip", label: "in progress" } },
    { title: "Unassigned", value: String(a.unassigned.issues), sub: `${num(a.unassigned.points)} points`, drill: { dimension: "unassigned", label: "unassigned" } },
    blockedUnknown
      ? { title: "Blocked", value: "Unknown", sub: UNKNOWN_BLOCKED }
      : { title: "Blocked", value: String(a.blocked.issues), sub: a.blocked.unknown > 0 ? `${a.blocked.unknown} issues with no signal` : "From status and links", drill: { dimension: "blocked", label: "blocked" } },
    { title: "Oldest active (days)", value: report.aging.oldestDays === null ? "-" : String(report.aging.oldestDays), sub: "Age since creation" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
      {items.map((c) => (
        <div key={c.title} className={card}>
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{c.title}</div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {c.drill ? <DrillButton target={{ dimension: c.drill.dimension, value: "", label: c.drill.label }} onDrill={onDrill}>{c.value}</DrillButton> : c.value}
          </div>
          <p className="mt-1 text-xs text-slate-500">{c.sub}</p>
        </div>
      ))}
    </div>
  );
}

export function SquadTable({ view, onDrill }: { view: DistributionView; onDrill: OnDrill }) {
  const cap = view.capacity;
  const capOf = (s: string) => cap?.find((c) => c.squad === s) ?? null;
  const head = [
    { label: "Squad" }, { label: "Active issues", right: true }, { label: "Points", right: true }, { label: "WIP", right: true }, { label: "Unassigned", right: true }, { label: "Blocked", right: true }, { label: "Members", right: true },
    ...(cap ? [{ label: "Delivery hours", right: true }, { label: "Planned hours", right: true }, { label: "Allocation", right: true }, { label: "Data" }] : []),
  ];
  return (
    <Section title="Squad capacity summary" note={cap ? "Assigned work next to capacity for the chosen period. Issues and points are not converted into hours." : "Choose a capacity period to see hours next to the assigned work."}>
      {view.report.bySquad.length === 0 ? (
        <p className="text-sm text-slate-500">No squads in this view.</p>
      ) : (
        <Table caption="Assigned work and capacity by squad" head={head}>
          {view.report.bySquad.map((s) => {
            const c = capOf(s.name);
            return (
              <tr key={s.name}>
                <th scope="row" className={`${td} font-medium text-slate-900`}><DrillButton target={{ dimension: "squad", value: s.name, label: s.name }} onDrill={onDrill}>{s.name}</DrillButton></th>
                <td className={`${td} text-right tabular-nums`}>{s.issues}</td>
                <td className={`${td} text-right tabular-nums`}>{num(s.points)}{s.missingPoints > 0 && <span className="block text-xs text-slate-500">{s.missingPoints} unestimated</span>}</td>
                <td className={`${td} text-right tabular-nums`}>{s.wipIssues}</td>
                <td className={`${td} text-right tabular-nums`}>{s.unassignedIssues}</td>
                <td className={`${td} text-right tabular-nums`} title={s.blockedIssues === null ? UNKNOWN_BLOCKED : undefined}>{s.blockedIssues === null ? "Unknown" : s.blockedIssues}</td>
                <td className={`${td} text-right tabular-nums`}>{s.members}</td>
                {cap && (c ? (
                  c.suppressed ? <td colSpan={4} className={`${td} text-slate-600`}>Suppressed (group too small to show)</td> : (
                    <>
                      <td className={`${td} text-right tabular-nums`}>{hours(c.deliveryHours)}</td>
                      <td className={`${td} text-right tabular-nums`}>{hours(c.plannedHours)}</td>
                      <td className={`${td} text-right tabular-nums`}>{pct(c.allocationPct)}</td>
                      <td className={td}>{!c.complete && <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">Incomplete</span>}</td>
                    </>
                  )
                ) : <td colSpan={4} className={`${td} text-slate-500`}>No capacity for this row</td>)}
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

const BREAKDOWNS: { id: Dimension; label: string; pick: (r: Report) => Row[] }[] = [
  { id: "squad", label: "Squad", pick: (r) => r.bySquad },
  { id: "priority", label: "Priority", pick: (r) => r.byPriority },
  { id: "project", label: "Project", pick: (r) => r.byProject },
  { id: "type", label: "Type", pick: (r) => r.byType },
  { id: "status", label: "Status", pick: (r) => r.byStatus },
  { id: "sprint", label: "Sprint", pick: (r) => r.bySprint },
];

function BarList({ rows, dimension, onDrill, unit }: { rows: { name: string; value: number; secondary: string }[]; dimension: Dimension; onDrill: OnDrill; unit: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.name}>
          <button type="button" onClick={() => onDrill({ dimension, value: r.name, label: r.name })} aria-label={`${r.name}: ${r.value} ${unit}, ${r.secondary}. Show issues.`} className="flex w-full items-center gap-3 rounded text-sm hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
            <span className="w-28 shrink-0 truncate text-left text-slate-700 sm:w-44" title={r.name}>{r.name}</span>
            <span className="h-4 flex-1 rounded bg-slate-100" aria-hidden="true"><span className="block h-4 rounded bg-sky-600" style={{ width: `${(r.value / max) * 100}%` }} /></span>
            <span className="w-28 shrink-0 text-right tabular-nums text-slate-900 sm:w-36">{r.value} <span className="text-xs text-slate-500">{r.secondary}</span></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function DistributionChart({ report, onDrill }: { report: Report; onDrill: OnDrill }) {
  const [tab, setTab] = useState<Dimension>("squad");
  const [asTable, setAsTable] = useState(false);
  const b = BREAKDOWNS.find((x) => x.id === tab) ?? BREAKDOWNS[0];
  const rows = b.pick(report);
  const label = (r: Row) => `${num(r.points)} pts${r.missingPoints > 0 ? `, ${r.missingPoints} unest.` : ""}`;
  return (
    <Section title="Workload distribution" note="Active issues, with story points as the secondary figure. Describes assigned work, not effort.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Breakdown" className="flex flex-wrap gap-1 text-xs">
          {BREAKDOWNS.map((x) => (
            <button key={x.id} type="button" aria-pressed={tab === x.id} onClick={() => setTab(x.id)} className={`rounded-lg border px-2.5 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${tab === x.id ? "border-slate-700 bg-slate-800 text-white" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>{x.label}</button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={asTable} onChange={(e) => setAsTable(e.target.checked)} /> Show as table</label>
      </div>
      {rows.length === 0 ? <p className="text-sm text-slate-500">Nothing to show.</p> : asTable ? (
        <Table caption={`Active work by ${b.label.toLowerCase()}`} head={[{ label: b.label }, { label: "Issues", right: true }, { label: "Points", right: true }, { label: "Unestimated", right: true }]}>
          {rows.map((r) => (
            <tr key={r.name}>
              <th scope="row" className={`${td} font-medium`}><DrillButton target={{ dimension: tab, value: r.name, label: r.name }} onDrill={onDrill}>{r.name}</DrillButton></th>
              <td className={`${td} text-right tabular-nums`}>{r.issues}</td><td className={`${td} text-right tabular-nums`}>{num(r.points)}</td><td className={`${td} text-right tabular-nums`}>{r.missingPoints}</td>
            </tr>
          ))}
        </Table>
      ) : <BarList rows={rows.map((r) => ({ name: r.name, value: r.issues, secondary: label(r) }))} dimension={tab} onDrill={onDrill} unit="issues" />}
    </Section>
  );
}

export function HeatmapPlaceholder() {
  return (
    <section className="rounded-xl border border-dashed border-slate-300 bg-white p-4" aria-label="Capacity heatmap">
      <h2 className="text-sm font-semibold text-slate-900">Capacity heatmap: coming from the capacity API</h2>
      <p className="mt-1 text-sm text-slate-500">A squads-by-weeks view needs weekly capacity data that the workload API does not return yet. Nothing is estimated in its place.</p>
    </section>
  );
}

export function Concentration({ report }: { report: Report }) {
  return (
    <Section title="WIP distribution and concentration" note="How in-progress work is spread across people within each squad. Shown only when there are enough in-progress issues.">
      {report.concentration.length === 0 ? <p className="text-sm text-slate-500">No in-progress work.</p> : (
        <Table caption="In-progress work concentration by squad" head={[{ label: "Squad" }, { label: "In progress", right: true }, { label: "Assignees", right: true }, { label: "Largest single share", right: true }, { label: "People over WIP limit", right: true }]}>
          {report.concentration.map((c) => (
            <tr key={c.squad}>
              <th scope="row" className={`${td} font-medium text-slate-900`}>{c.squad}</th>
              <td className={`${td} text-right tabular-nums`}>{c.wipIssues}</td><td className={`${td} text-right tabular-nums`}>{c.assignees}</td>
              <td className={`${td} text-right tabular-nums`}>{c.topSharePct === null ? <span title={c.note ?? undefined}>- <span className="text-xs text-slate-500">{c.note}</span></span> : pct(c.topSharePct)}</td>
              <td className={`${td} text-right tabular-nums`}>{c.personsOverLimit}</td>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}

export function Aging({ report, onDrill }: { report: Report; onDrill: OnDrill }) {
  const a = report.aging;
  const rows = a.buckets.map((b) => ({ name: b.label, value: b.issues, secondary: `${num(b.points)} pts` }));
  return (
    <Section title="Aging work" note="Basis: age since creation, not time in status.">
      {a.buckets.every((b) => b.issues === 0) && a.unknownAge === 0 ? <p className="text-sm text-slate-500">No active work.</p> : <BarList rows={rows} dimension="aging" onDrill={onDrill} unit="issues" />}
      {a.unknownAge > 0 && <p className="mt-2 text-xs text-slate-500">{a.unknownAge} issues have no creation date and are not in a bucket.</p>}
    </Section>
  );
}

export function BlockedSection({ report, onDrill }: { report: Report; onDrill: OnDrill }) {
  const unknown = report.active.blocked.issues === null;
  return (
    <Section title="Blocked work and status" note={unknown ? UNKNOWN_BLOCKED : "Blocked is a status containing 'block' or an open blocking link."}>
      <p className="mb-2 text-sm text-slate-700">
        Blocked overall: <b>{unknown ? "Unknown" : report.active.blocked.issues}</b>
        {!unknown && (report.active.blocked.issues ?? 0) > 0 && <> · <DrillButton target={{ dimension: "blocked", value: "", label: "blocked" }} onDrill={onDrill} className="text-blue-700">Show blocked issues</DrillButton></>}
      </p>
      <Table caption="Active issues by status and blocked count by squad" head={[{ label: "Status" }, { label: "Issues", right: true }, { label: "Points", right: true }]}>
        {report.byStatus.map((s) => (
          <tr key={s.name}>
            <th scope="row" className={`${td} font-medium`}><DrillButton target={{ dimension: "status", value: s.name, label: s.name }} onDrill={onDrill}>{s.name}</DrillButton></th>
            <td className={`${td} text-right tabular-nums`}>{s.issues}</td><td className={`${td} text-right tabular-nums`}>{num(s.points)}</td>
          </tr>
        ))}
      </Table>
      <div className="mt-3"><Table caption="Blocked issues per squad" head={[{ label: "Squad" }, { label: "Blocked", right: true }]}>
        {report.bySquad.map((s) => (
          <tr key={s.name}><th scope="row" className={`${td} font-medium`}>{s.name}</th><td className={`${td} text-right tabular-nums`}>{s.blockedIssues === null ? "Unknown" : s.blockedIssues}</td></tr>
        ))}
      </Table></div>
    </Section>
  );
}

export function Trend({ report }: { report: Report }) {
  const pts = report.trend.points;
  const series = (name: string, color: string, k: "created" | "resolved" | "openAtEnd") => ({ name, color, points: pts.map((p) => ({ date: p.weekEnd, value: p[k] })) });
  const bl = report.backlog;
  return (
    <Section title="Weekly trend" note={bl.rising === null ? `Backlog: Not enough history. ${bl.note}` : `Backlog: ${bl.rising ? "rising" : "not rising"}. ${bl.note}`}>
      <LineChart title="Created, resolved and open at week end" series={[series("Created", "#0369a1", "created"), series("Resolved", "#0f766e", "resolved"), series("Open at end", "#b45309", "openAtEnd")]} />
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-xs text-slate-600">Show as table</summary>
        <Table caption="Weekly created, resolved and open issues" head={[{ label: "Week ending" }, { label: "Created", right: true }, { label: "Resolved", right: true }, { label: "Open at end", right: true }]}>
          {pts.map((p) => (
            <tr key={p.weekEnd}><th scope="row" className={`${td} font-medium`}>{p.weekEnd}</th><td className={`${td} text-right tabular-nums`}>{p.created}</td><td className={`${td} text-right tabular-nums`}>{p.resolved}</td><td className={`${td} text-right tabular-nums`}>{p.openAtEnd}</td></tr>
          ))}
        </Table>
      </details>
      {report.trend.doneWithoutResolution > 0 && <p className="mt-2 text-xs text-slate-500">{report.trend.doneWithoutResolution} done issues have no resolution date and are not in the resolved line.</p>}
    </Section>
  );
}

const INDICATOR = { over_allocated: "Over planned allocation", under_allocated: "Under planned allocation", within: "Within plan", unknown: "Unknown (no hours plan)" } as const;

export function People({ people }: { people: NonNullable<DistributionView["people"]> }) {
  return (
    <Section title="Engineer allocation" note="Listed in the order given, not by load. Counts describe assigned work; they are not a measure of performance or effort.">
      {people.length === 0 ? <p className="text-sm text-slate-500">No people in this view.</p> : (
        <Table caption="Assigned work and planned allocation by engineer" head={[{ label: "Name" }, { label: "Squad" }, { label: "Active issues", right: true }, { label: "WIP", right: true }, { label: "Active points", right: true }, { label: "Blocked", right: true }, { label: "Oldest (days)", right: true }, { label: "Plan indicator" }, { label: "Allocation", right: true }, { label: "Delivery hours", right: true }]}>
          {people.map((p) => (
            <tr key={p.assigneeId}>
              <th scope="row" className={`${td} font-medium text-slate-900`}>{p.name}</th>
              <td className={td}>{p.squad ?? "No squad"}</td>
              <td className={`${td} text-right tabular-nums`}>{p.activeIssues}</td><td className={`${td} text-right tabular-nums`}>{p.wipIssues}</td>
              <td className={`${td} text-right tabular-nums`}>{num(p.activePoints)}{p.missingPoints > 0 && <span className="block text-xs text-slate-500">{p.missingPoints} unestimated</span>}</td>
              <td className={`${td} text-right tabular-nums`}>{p.blockedIssues === null ? "Unknown" : p.blockedIssues}</td>
              <td className={`${td} text-right tabular-nums`}>{p.oldestDays ?? "-"}</td>
              <td className={td}>{INDICATOR[p.indicator]}</td>
              <td className={`${td} text-right tabular-nums`}>{pct(p.allocationPct)}</td>
              <td className={`${td} text-right tabular-nums`}>{hours(p.capacity?.deliveryHours ?? null)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}
