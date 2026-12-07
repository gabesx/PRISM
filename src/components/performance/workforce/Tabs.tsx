"use client";

import { useMemo, useState } from "react";
import { api } from "@/components/performance/capacity/shared";
import type { RowTotals, ScenarioOp, TeamRow } from "@/lib/workforce/analysis";
import { committedText, deliveryText, fmtHours, gapText, teamPeriodCsv } from "@/lib/workforce/format";
import type { WorkforceView as View } from "@/lib/workforce/load";
import { btn, card, ConfidenceBadge, Definition, field, GapCell, td, th, Unavailable } from "./shared";

export function RolesTab({ view }: { view: View }) {
  const r = view.roles;
  const teams = [...new Set(r.cells.map((c) => c.team))];
  const roleNames = [...new Set(r.cells.map((c) => c.role))];
  const cell = (team: string, role: string) => r.cells.find((c) => c.team === team && c.role === role);
  return (
    <div className="space-y-4">
      <section aria-labelledby="roles-h" className={`${card} overflow-hidden`}>
        <h2 id="roles-h" className="p-3 text-sm font-semibold text-slate-900">Role coverage (declared in the roster)</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <caption className="sr-only">People, net available hours and teams per declared role. Roles with fewer than 3 people are suppressed unless you have individual access.</caption>
            <thead className="bg-slate-50"><tr><th scope="col" className={th}>Role</th><th scope="col" className={th}>People</th><th scope="col" className={th}>Net available</th><th scope="col" className={th}>Unknown capacity</th><th scope="col" className={th}>Teams</th><th scope="col" className={th}>Single-person teams</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {r.rows.map((x) => x.suppressed ? (
                <tr key={x.role}><th scope="row" className={`${td} font-medium`}>{x.role}</th><td className={`${td} text-slate-500`} colSpan={5}>Fewer than 3 people: suppressed at your access level.</td></tr>
              ) : (
                <tr key={x.role}><th scope="row" className={`${td} font-medium text-slate-900`}>{x.role}{!x.declared && <span className="ml-1 text-xs font-normal text-slate-500">(roster has no role for them)</span>}</th>
                  <td className={td}>{x.people}</td><td className={td}>{fmtHours(x.netHours)}</td><td className={td}>{x.unknownPeople} {x.unknownPeople === 1 ? "person" : "people"}</td><td className={td}>{x.teams}</td>
                  <td className={td}>{x.singlePersonTeams ? <span className="font-medium text-amber-900"><span aria-hidden>⚠ </span>{x.singlePersonTeams} {x.singlePersonTeams === 1 ? "team depends" : "teams depend"} on one person</span> : "None"}</td></tr>
              ))}
              {r.rows.length === 0 && <tr><td className={td} colSpan={6}>No people in scope for this period.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="p-3"><Definition title="Definition and limits"><p>Source: the roster&apos;s declared role (Settings → Team Roster). Not inferred from Jira assignments or Workload Analysis. Distinct people are counted once even if split across teams.</p><p>There is no source for the roles a team <em>needs</em>, so coverage is shown as who holds each role, not as a gap against a requirement.</p><p>A single-person dependency is a team where exactly one person holds a role. Counts are shown to everyone whose group is reportable; names need individual access (People tab).</p></Definition></div>
      </section>

      {teams.length > 0 && (
        <section aria-labelledby="matrix-h" className={`${card} overflow-hidden`}>
          <h2 id="matrix-h" className="p-3 text-sm font-semibold text-slate-900">Headcount by team and role</h2>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <caption className="sr-only">Number of people per team and declared role. A warning marker means exactly one person holds the role in that team.</caption>
              <thead className="bg-slate-50"><tr><th scope="col" className={th}>Team</th>{roleNames.map((n) => <th key={n} scope="col" className={th}>{n}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{teams.map((t) => (
                <tr key={t}><th scope="row" className={`${td} font-medium text-slate-900`}>{t}</th>{roleNames.map((n) => { const c = cell(t, n); return (
                  <td key={n} className={td}>{!c ? "0" : c.suppressed ? <span className="text-slate-500" title="Fewer than 3 people">Suppressed</span> : c.singlePerson ? <span className="font-medium text-amber-900"><span aria-hidden>⚠ </span>1 (single-person)</span> : c.people}</td>); })}</tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}
      <Unavailable what="Skills and competencies" reason={view.skills.reason} />
    </div>
  );
}

export function PeopleTab({ view }: { view: View }) {
  const [key, setKey] = useState<"name" | "role" | "team">("name");
  const people = view.people;
  const sorted = useMemo(() => {
    if (!people) return [];
    const v = (p: NonNullable<typeof people>[number]) => (key === "name" ? p.name : key === "role" ? p.role ?? "￿" : p.teams[0]?.team ?? "￿");
    return [...people].sort((a, b) => v(a).localeCompare(v(b)) || a.name.localeCompare(b.name));
  }, [people, key]);
  if (!people) return <Unavailable what="Per-person view" reason="Individual access (capacity.view_individual) is needed to see people by name. Team and role views above are aggregates and stay available." />;
  return (
    <section aria-labelledby="people-h" className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <h2 id="people-h" className="text-sm font-semibold text-slate-900">People: aggregate capacity and declared role (planning view, not an assessment)</h2>
        <label className="text-xs text-slate-600">Sort by <select className={`${field} ml-1`} value={key} onChange={(e) => setKey(e.target.value as typeof key)}><option value="name">Name</option><option value="role">Role</option><option value="team">Team</option></select></label>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <caption className="sr-only">Declared role, level, teams and capacity hours per person for the selected period.</caption>
          <thead className="bg-slate-50"><tr>{["Person", "Role", "Level", "Teams (share)", "Gross", "Unavailable", "Net available", "Non-delivery", "Delivery capacity", "Schedule"].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{sorted.map((p) => (
            <tr key={p.jiraUserId}>
              <th scope="row" className={`${td} font-medium text-slate-900`}>{p.name}</th><td className={td}>{p.role ?? "Not declared"}</td><td className={td}>{p.level ?? "Not declared"}</td>
              <td className={td}>{p.teams.map((t) => `${t.team} (${t.sharePct}%)`).join(", ")}</td>
              <td className={td}>{p.status === "unknown" ? "Unknown" : fmtHours(p.grossHours)}</td><td className={td}>{p.status === "unknown" ? "Unknown" : fmtHours(p.unavailableHours)}</td>
              <td className={td}>{p.status === "unknown" ? "Unknown" : p.status === "partial" ? `Incomplete (≥ ${fmtHours(p.netHours)})` : fmtHours(p.netHours)}</td>
              <td className={td}>{p.status === "unknown" ? "Unknown" : fmtHours(p.nonDeliveryHours)}</td>
              <td className={td}>{p.status === "unknown" ? "Unknown" : p.status === "partial" ? `Incomplete (≥ ${fmtHours(p.deliveryHours)})` : fmtHours(p.deliveryHours)}</td>
              <td className={td}>{p.status === "known" ? "Complete" : p.status === "partial" ? "Partly missing" : "Missing"}</td>
            </tr>
          ))}{sorted.length === 0 && <tr><td className={td} colSpan={10}>No people in scope.</td></tr>}</tbody>
        </table>
      </div>
      <p className="p-3 text-xs text-slate-500">Capacity is available time, not output. Nothing here scores, ranks or labels a person; the list is ordered by name unless you pick another sort. Skills are unavailable (no source).</p>
    </section>
  );
}

type Draft = { type: ScenarioOp["type"]; team: string; team2: string; person: string; count: string; hours: string; alloc: string; pct: string; mode: "percent" | "hours"; value: string; days: string };
const blank = (team = ""): Draft => ({ type: "add_headcount", team, team2: "", person: "", count: "1", hours: "8", alloc: "100", pct: "50", mode: "percent", value: "10", days: "5" });
type Result = { period: { start: string; end: string }; baseline: { rows: TeamRow[]; totals: RowTotals }; scenario: { rows: TeamRow[]; totals: RowTotals; notes: string[]; hypotheticalTeams: string[] } };

function opLabel(o: ScenarioOp): string {
  switch (o.type) {
    case "add_headcount": return `Add ${o.count} × ${o.hoursPerDay} h/day at ${o.allocationPct}% to ${o.team}`;
    case "remove_headcount": return `Remove ${o.count} from ${o.team}`;
    case "move_person": return `Move ${o.pct}% of person #${o.jiraUserId}: ${o.fromTeam} → ${o.toTeam}`;
    case "adjust_demand": return `Demand ${o.mode === "percent" ? `${o.value > 0 ? "+" : ""}${o.value}%` : `${o.value > 0 ? "+" : ""}${o.value} h`} for ${o.team ?? "all teams"}`;
    case "model_leave": return `${o.people} people on leave ${o.days} days × ${o.hoursPerDay} h in ${o.team}`;
  }
}

export function ScenariosTab({ view, allowed, filters }: { view: View; allowed: boolean; filters: { teams: string[]; roles: string[] } }) {
  const teamNames = view.teams.map((t) => t.team);
  const [d, setD] = useState<Draft>(() => blank(teamNames[0] ?? ""));
  const [ops, setOps] = useState<ScenarioOp[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  if (!allowed) return <Unavailable what="Scenarios" reason="Running what-if scenarios needs the forecast.run capability, which your role does not hold." />;

  const add = () => {
    const n = Number, team = d.team || teamNames[0];
    let op: ScenarioOp;
    if (d.type === "add_headcount") op = { type: "add_headcount", team, count: n(d.count), hoursPerDay: n(d.hours), allocationPct: n(d.alloc) };
    else if (d.type === "remove_headcount") op = { type: "remove_headcount", team, count: n(d.count) };
    else if (d.type === "move_person") op = { type: "move_person", jiraUserId: n(d.person), fromTeam: team, toTeam: d.team2, pct: n(d.pct) };
    else if (d.type === "adjust_demand") op = { type: "adjust_demand", team: d.team === "*" ? null : team, mode: d.mode, value: n(d.value) };
    else op = { type: "model_leave", team, people: n(d.count), days: n(d.days), hoursPerDay: n(d.hours) };
    setOps([...ops, op]); setRes(null); setErr(null);
  };
  const run = async () => {
    setBusy(true); setErr(null);
    const r = await api<Result>("/api/performance/workforce-analysis/scenario", { method: "POST", body: { start: view.period.start, end: view.period.end, teams: filters.teams, roles: filters.roles, ops } });
    setBusy(false);
    if (r.ok) setRes(r.data); else setErr(r.message);
  };
  const reset = () => { setOps([]); setRes(null); setErr(null); };
  const download = () => {
    if (!res) return;
    const csv = teamPeriodCsv([{ label: "Scenario (whole period)", rows: res.scenario.rows }], { period: res.period, teams: filters.teams, roles: filters.roles, generatedAt: view.generatedAt, hypothetical: true });
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = `workforce-scenario-${res.period.start}-${res.period.end}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const people = view.people ?? [];
  const lab = "block text-xs font-semibold uppercase tracking-wide text-slate-500";
  return (
    <div className="space-y-4">
      <div role="note" className="rounded-xl border-2 border-dashed border-violet-300 bg-violet-50 p-3 text-sm text-violet-900"><strong>Hypothetical.</strong> Scenarios only recalculate this page&apos;s figures in memory. They are never saved and never change schedules, memberships, leave or planned hours. Reset or leave the page to discard.</div>
      <section aria-labelledby="sb-h" className={`${card} space-y-3 p-4`}>
        <h2 id="sb-h" className="text-sm font-semibold text-slate-900">Add a change</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className={lab}>Change<select className={`${field} mt-1 block normal-case`} value={d.type} onChange={(e) => setD({ ...d, type: e.target.value as Draft["type"] })}>
            <option value="add_headcount">Add headcount</option><option value="remove_headcount">Remove headcount</option>{people.length > 0 && <option value="move_person">Move a person between teams</option>}<option value="adjust_demand">Adjust demand</option><option value="model_leave">Model leave</option></select></label>
          <label className={lab}>{d.type === "move_person" ? "From team" : "Team"}<select className={`${field} mt-1 block normal-case`} value={d.team} onChange={(e) => setD({ ...d, team: e.target.value })}>{d.type === "adjust_demand" && <option value="*">All teams</option>}{teamNames.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
          {d.type === "move_person" && <>
            <label className={lab}>To team<select className={`${field} mt-1 block normal-case`} value={d.team2} onChange={(e) => setD({ ...d, team2: e.target.value })}><option value="">Choose…</option>{teamNames.filter((t) => t !== d.team).map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
            <label className={lab}>Person<select className={`${field} mt-1 block normal-case`} value={d.person} onChange={(e) => setD({ ...d, person: e.target.value })}><option value="">Choose…</option>{people.filter((p) => p.teams.some((t) => t.team === (d.team || teamNames[0]))).map((p) => <option key={p.jiraUserId} value={p.jiraUserId}>{p.name}</option>)}</select></label>
            <label className={lab}>Share moved (%)<input className={`${field} mt-1 block w-20`} inputMode="numeric" value={d.pct} onChange={(e) => setD({ ...d, pct: e.target.value })} /></label></>}
          {(d.type === "add_headcount" || d.type === "remove_headcount" || d.type === "model_leave") && <label className={lab}>{d.type === "model_leave" ? "People" : "Headcount"}<input className={`${field} mt-1 block w-20`} inputMode="numeric" value={d.count} onChange={(e) => setD({ ...d, count: e.target.value })} /></label>}
          {(d.type === "add_headcount" || d.type === "model_leave") && <label className={lab}>Hours / day<input className={`${field} mt-1 block w-20`} inputMode="decimal" value={d.hours} onChange={(e) => setD({ ...d, hours: e.target.value })} /></label>}
          {d.type === "add_headcount" && <label className={lab}>Allocation (%)<input className={`${field} mt-1 block w-20`} inputMode="numeric" value={d.alloc} onChange={(e) => setD({ ...d, alloc: e.target.value })} /></label>}
          {d.type === "model_leave" && <label className={lab}>Days each<input className={`${field} mt-1 block w-20`} inputMode="decimal" value={d.days} onChange={(e) => setD({ ...d, days: e.target.value })} /></label>}
          {d.type === "adjust_demand" && <>
            <label className={lab}>By<select className={`${field} mt-1 block normal-case`} value={d.mode} onChange={(e) => setD({ ...d, mode: e.target.value as "percent" | "hours" })}><option value="percent">Percent</option><option value="hours">Hours</option></select></label>
            <label className={lab}>Amount (±)<input className={`${field} mt-1 block w-24`} inputMode="decimal" value={d.value} onChange={(e) => setD({ ...d, value: e.target.value })} /></label></>}
          <button type="button" className={btn} onClick={add} disabled={ops.length >= 12 || teamNames.length === 0}>Add change</button>
        </div>
        {ops.length > 0 && (
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700" aria-label="Changes in this scenario">{ops.map((o, i) => <li key={i}>{opLabel(o)} <button type="button" className="ml-2 text-xs text-slate-500 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500" onClick={() => { setOps(ops.filter((_, j) => j !== i)); setRes(null); }}>remove</button></li>)}</ol>
        )}
        <div className="flex gap-2"><button type="button" className={btn} onClick={run} disabled={busy || ops.length === 0}>{busy ? "Calculating…" : "Compare with baseline"}</button><button type="button" className={btn} onClick={reset} disabled={ops.length === 0 && !res}>Reset</button></div>
        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
      </section>
      {res && (
        <section aria-labelledby="sr-h" className={`${card} overflow-hidden border-violet-300`}>
          <div className="flex flex-wrap items-center justify-between gap-2 bg-violet-50 p-3"><h2 id="sr-h" className="text-sm font-semibold text-violet-900">Hypothetical result vs live baseline ({res.period.start} to {res.period.end})</h2><button type="button" className={btn} onClick={download}>Export scenario CSV</button></div>
          <div className="overflow-x-auto"><table className="min-w-full divide-y divide-slate-200">
            <caption className="sr-only">Baseline and hypothetical delivery capacity, committed demand and gap per team, in hours. Every scenario figure is hypothetical.</caption>
            <thead className="bg-slate-50"><tr><th scope="col" className={th}>Team</th><th scope="col" className={th}>Baseline delivery capacity</th><th scope="col" className={th}>Scenario delivery capacity (hypothetical)</th><th scope="col" className={th}>Committed</th><th scope="col" className={th}>Baseline gap</th><th scope="col" className={th}>Scenario gap (hypothetical)</th><th scope="col" className={th}>Confidence</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{res.scenario.rows.map((r, i) => { const b = res.baseline.rows[i]; const hyp = res.scenario.hypotheticalTeams.includes(r.team); return (
              <tr key={r.team}><th scope="row" className={`${td} font-medium text-slate-900`}>{r.team}{hyp && <span className="ml-1 rounded bg-violet-100 px-1 text-xs font-normal text-violet-900">changed</span>}</th>
                <td className={td}>{deliveryText(b)}</td><td className={td}>{deliveryText(r)}</td><td className={td}>{committedText(r)}</td><td className={td}><GapCell gap={b.gap} /></td><td className={td}><GapCell gap={r.gap} /></td><td className={td}><ConfidenceBadge level={r.confidence} reasons={r.confidenceReasons} /></td></tr>); })}</tbody>
          </table></div>
          <div className="space-y-1 p-3 text-xs text-slate-600"><p className="font-semibold text-slate-700">How each change was applied</p><ul className="list-disc pl-5">{res.scenario.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <p>Overall gap: baseline {gapText(res.baseline.totals.gapHours == null ? { kind: "not_comparable", reason: "no_committed_demand", message: "" } : { kind: "value", hours: res.baseline.totals.gapHours, sign: res.baseline.totals.gapHours > 0 ? "headroom" : res.baseline.totals.gapHours < 0 ? "shortfall" : "balanced" }).value}; scenario {gapText(res.scenario.totals.gapHours == null ? { kind: "not_comparable", reason: "no_committed_demand", message: "" } : { kind: "value", hours: res.scenario.totals.gapHours, sign: res.scenario.totals.gapHours > 0 ? "headroom" : res.scenario.totals.gapHours < 0 ? "shortfall" : "balanced" }).value} (hypothetical).</p></div>
        </section>
      )}
    </div>
  );
}

const METHOD: { name: string; def: string; source: string; limits: string }[] = [
  { name: "Gross capacity", def: "Scheduled hours on each person's working days, times their share of the team.", source: "Capacity schedules and memberships (Capacity page).", limits: "A person with no schedule on a day contributes nothing and is counted as unknown, never as a full-time schedule." },
  { name: "Unavailable time", def: "Holidays plus approved leave on scheduled working days. A date that is both counts once.", source: "Holiday lists (region of the person's schedule) and leave days.", limits: "A region with no holidays recorded in the period subtracts none; the page says so." },
  { name: "Net available capacity", def: "Gross minus unavailable.", source: "Capacity engine.", limits: "Incomplete rows show a lower bound, written as '≥'." },
  { name: "Delivery capacity", def: "Net available minus recorded non-delivery hours (interviews, training). An authorised manual override replaces the computed figure. Non-delivery hours stay visible beside it.", source: "Capacity engine (non-delivery adjustments).", limits: "Only non-delivery time that was explicitly recorded is subtracted; nothing is estimated." },
  { name: "Committed demand", def: "Delivery work planned for the team in the period (prorated by calendar days when a record only partly overlaps). Team leads record it monthly and update it when scope or staffing changes materially.", source: "Capacity planning records, kind 'planned'.", limits: "Nothing recorded means 'Not recorded', not zero. Forecast demand (story points) and historical effort are not used: different units, or no logged-effort source." },
  { name: "Capacity gap", def: "Delivery capacity minus committed delivery demand. Positive: headroom. Negative: shortfall.", source: "Derived.", limits: "Shown only when capacity is complete and a plan is recorded; otherwise 'Not comparable'. A plan not updated for over a month is flagged. Headroom is not idle time; a shortfall is not proof of understaffing." },
  { name: "Confidence", def: "High: complete schedules, a recorded plan, no data findings. Medium: complete capacity but demand missing or a finding applies. Low: incomplete capacity.", source: "Derived from the completeness of the inputs.", limits: "It rates the inputs, not the future. It is never a judgment of people." },
  { name: "Roles", def: "The roster's declared role, over distinct people.", source: "Team Roster (Settings).", limits: "Not inferred from Jira. Groups under 3 people are suppressed without individual access. No skills source exists, so skills are unavailable." },
];

export function Methodology() {
  return (
    <section aria-labelledby="method-h" className={`${card} p-4`}>
      <h2 id="method-h" className="text-sm font-semibold text-slate-900">Methodology: definitions, sources and limits</h2>
      <p className="mt-1 text-xs text-slate-500">Independent of Workload Analysis: it reads none of its tables or hours. Estimates are planning aids. See docs/workforce-analysis.md.</p>
      <dl className="mt-2 grid gap-3 md:grid-cols-2">{METHOD.map((m) => (
        <div key={m.name} className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700"><dt className="font-semibold text-slate-900">{m.name}</dt><dd className="mt-1"><p>{m.def}</p><p className="mt-1"><span className="font-semibold">Source:</span> {m.source}</p><p className="mt-1"><span className="font-semibold">Limits:</span> {m.limits}</p></dd></div>
      ))}</dl>
    </section>
  );
}
