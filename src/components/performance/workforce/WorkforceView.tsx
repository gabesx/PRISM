"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import DataFreshnessChip from "@/components/performance/DataFreshnessChip";
import MultiPick from "@/components/performance/MultiPick";
import { api, fmtDateTime, fmtDate } from "@/components/performance/capacity/shared";
import { addDays, isoWeekday, isYmd } from "@/lib/capacity/calc";
import { committedText, deliveryText, fmtHours, netText, sortTeamRows, teamPeriodCsv, type SortKey } from "@/lib/workforce/format";
import type { WorkforceView as View } from "@/lib/workforce/load";
import { Methodology, PeopleTab, RolesTab, ScenariosTab } from "./Tabs";
import { btn, card, ConfidenceBadge, Definition, field, GapCell, td, th } from "./shared";

type Resp = { view: View; capabilities: { individual: boolean; scenarios: boolean } };
type Remote = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: Resp };
const TABS = [
  ["overview", "Overview"],
  ["teams", "Teams"],
  ["roles", "Roles and skills"],
  ["people", "People"],
  ["scenarios", "Scenarios"],
] as const;
type Tab = (typeof TABS)[number][0];

const localYmd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Default planning window: this Monday through twelve weeks (84 days). */
function defaultPeriod() {
  const today = localYmd(new Date());
  const monday = addDays(today, -(isoWeekday(today) - 1));
  return { start: monday, end: addDays(monday, 83) };
}

export default function WorkforceView() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500" role="status">Loading Workforce Analysis…</div>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const def = useMemo(() => defaultPeriod(), []);
  const start = isYmd(sp.get("start")) ? sp.get("start")! : def.start;
  const end = isYmd(sp.get("end")) ? sp.get("end")! : def.end;
  const teams = sp.getAll("team");
  const roles = sp.getAll("role");
  const granularity = (["auto", "week", "month"] as const).find((g) => g === sp.get("granularity")) ?? "auto";
  const tab = (TABS.find(([id]) => id === sp.get("view"))?.[0] ?? "overview") as Tab;

  const set = (patch: Record<string, string | string[] | null>) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      q.delete(k);
      if (Array.isArray(v)) v.forEach((x) => q.append(k, x));
      else if (v !== null) q.set(k, v);
    }
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  // A plain string: the effect below re-runs only when it changes.
  const q = new URLSearchParams({ start, end, granularity });
  teams.forEach((t) => q.append("team", t));
  roles.forEach((r) => q.append("role", r));
  const url = `/api/performance/workforce-analysis?${q.toString()}`;

  const [res, setRes] = useState<{ url: string; r: Remote } | null>(null);
  useEffect(() => {
    let off = false;
    api<Resp>(url).then((r) => !off && setRes({ url, r: r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message } }));
    return () => { off = true; };
  }, [url]);
  const remote: Remote = res?.url === url ? res.r : { status: "loading" };
  const periodBad = end < start;

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Workforce Analysis</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">Can the available workforce cover the demand we have on record? Capacity comes from recorded schedules, leave and holidays; demand is only what has been committed. Figures are planning estimates, not facts about individuals.</p>
        </div>
        <DataFreshnessChip />
      </header>

      <section aria-label="Filters" className={`${card} p-3`}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">From<input type="date" className={`${field} mt-1 block normal-case`} value={start} onChange={(e) => isYmd(e.target.value) && set({ start: e.target.value })} /></label>
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">To<input type="date" className={`${field} mt-1 block normal-case`} value={end} onChange={(e) => isYmd(e.target.value) && set({ end: e.target.value })} /></label>
          <MultiPick label="Team / squad" allLabel="All teams" noun="teams" options={(remote.status === "ok" ? remote.data.view.filters.availableTeams : teams).map((t) => ({ value: t, label: t }))} selected={teams} onChange={(n) => set({ team: n })} />
          <MultiPick label="Role" allLabel="All roles" noun="roles" options={(remote.status === "ok" ? remote.data.view.filters.availableRoles : roles).map((t) => ({ value: t, label: t }))} selected={roles} onChange={(n) => set({ role: n })} />
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Periods
            <select className={`${field} mt-1 block normal-case`} value={granularity} onChange={(e) => set({ granularity: e.target.value })}>
              <option value="auto">Auto</option><option value="week">Weekly</option><option value="month">Monthly</option>
            </select>
          </label>
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Employment status
            <select className={`${field} mt-1 block normal-case`} disabled aria-describedby="emp-note" value="active"><option value="active">Active only</option></select>
          </label>
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Skill
            <select className={`${field} mt-1 block normal-case`} disabled aria-describedby="skill-note" value=""><option value="">Unavailable</option></select>
          </label>
        </div>
        <p id="emp-note" className="sr-only">Only active people are loaded, so employment status cannot be changed.</p>
        <p id="skill-note" className="sr-only">No skills source exists, so the skill filter is unavailable.</p>
        {periodBad && <p role="alert" className="mt-2 text-sm text-rose-700">The period ends before it starts.</p>}
      </section>

      {remote.status === "ok" && <ActiveFilters view={remote.data.view} />}

      <div role="tablist" aria-label="Workforce Analysis views" className="flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" id={`wf-tab-${id}`} aria-selected={tab === id} aria-controls="wf-panel" type="button" onClick={() => set({ view: id })}
            className={`-mb-px rounded-t-lg border border-b-0 px-3 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 ${tab === id ? "border-slate-200 bg-white font-semibold text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"}`}>{label}</button>
        ))}
      </div>

      <div id="wf-panel" role="tabpanel" aria-labelledby={`wf-tab-${tab}`} className="space-y-4">
        {periodBad ? null : remote.status === "loading" ? (
          <div role="status" aria-label="Loading workforce analysis" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-28 animate-pulse rounded-xl bg-slate-100" />)}</div>
        ) : remote.status === "error" ? (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">Could not load Workforce Analysis: {remote.message}</div>
        ) : (
          <>
            {tab === "overview" && <Overview view={remote.data.view} />}
            {tab === "teams" && <Teams view={remote.data.view} />}
            {tab === "roles" && <RolesTab view={remote.data.view} />}
            {tab === "people" && <PeopleTab view={remote.data.view} />}
            {tab === "scenarios" && <ScenariosTab view={remote.data.view} allowed={remote.data.capabilities.scenarios} filters={{ teams, roles }} />}
          </>
        )}
        <Methodology />
      </div>
    </div>
  );
}

/** A freshness stamp, or a plain statement that no record exists (never a bare dash). */
const changed = (iso: string | null) => (iso ? fmtDateTime(iso) : "no record");

function ActiveFilters({ view }: { view: View }) {
  const f = view.filters;
  return (
    <section aria-label="Active filters and data refresh" className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <span className="font-semibold text-slate-700">Showing:</span> {fmtDate(view.period.start)} – {fmtDate(view.period.end)} · {view.granularity === "week" ? "weekly" : "monthly"} periods ·
      {" "}{f.teams.length === f.availableTeams.length ? "all teams" : `${f.teams.length} of ${f.availableTeams.length} teams`} ·
      {" "}{f.roles.length === 0 ? "all roles" : `roles: ${f.roles.join(", ")}`} · active people only · no skill filter.
      <span className="ml-1">Calculated {fmtDateTime(view.generatedAt)}. Source records last changed: schedules {changed(view.freshness.schedulesUpdatedAt)}, memberships {changed(view.freshness.membershipsUpdatedAt)}, planned hours {changed(view.freshness.adjustmentsUpdatedAt)}.</span>
      {view.freshness.stale && <strong className="ml-1 text-amber-800">Some schedule records are more than 90 days old.</strong>}
      {view.restricted && <strong className="ml-1">Limited to the people your access allows.</strong>}
      {view.truncated && <strong className="ml-1 text-amber-800">More teams exist than are shown; narrow the filter.</strong>}
    </section>
  );
}

function Stat({ label, value, sub, children }: { label: string; value: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className={`${card} p-4`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
      {children}
    </div>
  );
}

function Overview({ view }: { view: View }) {
  const t = view.totals;
  const lower = !t.complete;
  return (
    <>
      {view.warnings.length > 0 && (
        <section aria-label="Data findings" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">Data findings that affect these figures</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{view.warnings.map((w) => <li key={w.code}>{w.message}{w.teams.length > 0 && <span className="text-amber-800"> ({w.teams.join(", ")})</span>}</li>)}</ul>
        </section>
      )}
      <section aria-label="Summary" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Delivery capacity" value={t.deliveryHours == null ? "Unknown" : `${lower ? "≥ " : ""}${fmtHours(t.deliveryHours)}`} sub={t.deliveryHours == null ? "No schedules on record for anyone in scope" : lower ? "Incomplete: a lower bound" : `Net ${fmtHours(t.netHours)} − ${fmtHours(t.nonDeliveryHours)} non-delivery · ${t.members} people`}>
          <Definition title="Definition"><p>Net available capacity (scheduled hours minus holidays and approved leave, each date once, times each person&apos;s team share) minus recorded non-delivery hours (interviews, training). This is the capacity the gap is measured against.</p><p>Source: capacity schedules, memberships, holiday lists, leave days and non-delivery adjustments. Window: the selected period.</p><p>Limit: people with no schedule are unknown, not zero, so the total is a lower bound. Non-delivery hours stay visible in the tables and are never hidden inside the gap.</p></Definition>
        </Stat>
        <Stat label="Committed demand" value={t.committedHours == null ? "Not recorded" : fmtHours(t.committedHours)} sub="Planned hours on record">
          <Definition title="Definition"><p>Planned hours recorded for each team. A team with none recorded has unknown demand, not zero.</p><p>Forecast demand (story points) and historical effort are not added: different units, or no logged-effort source.</p></Definition>
        </Stat>
        <Stat label="Capacity gap" value={t.gapHours == null ? "Not comparable" : `${t.gapHours > 0 ? "+" : t.gapHours < 0 ? "−" : ""}${fmtHours(Math.abs(t.gapHours))}`} sub={t.gapHours == null ? "Needs complete capacity and a recorded plan" : `${t.gapHours > 0 ? "Headroom" : t.gapHours < 0 ? "Shortfall" : "Balanced"} over ${t.comparableTeams} comparable ${t.comparableTeams === 1 ? "team" : "teams"}`}>
          <Definition title="Definition"><p>Delivery capacity minus committed delivery demand, only for teams where capacity is complete and a plan is recorded. Positive: headroom. Negative: shortfall.</p><p>Headroom is not idle time and a shortfall is not proof of understaffing: demand may be incomplete or out of date. Non-delivery hours are excluded from the comparison and shown separately.</p></Definition>
        </Stat>
        <Stat label="Data completeness" value={t.completenessPct == null ? "Unknown" : `${t.completenessPct}%`} sub="Members with a complete schedule"><div className="mt-2"><ConfidenceBadge level={t.confidence} /></div>
          <Definition title="Definition"><p>Share of team members whose schedule covers every day they belong to the team. Confidence is the lowest of the teams: high needs complete schedules, a recorded plan and no findings.</p></Definition>
        </Stat>
        <Stat label="Role coverage" value={view.roles.rows.length === 0 ? "Unknown" : `${view.roles.rows.filter((r) => r.declared).length} roles`} sub={view.roles.rows.length === 0 ? "No people in scope for these filters" : view.roles.undeclaredPeople ? `${view.roles.undeclaredPeople} people with no declared role` : "All people have a declared role"}>
          <Definition title="Definition"><p>Roles are the roster&apos;s declared roles. Skills are unavailable: no skills source exists. See Roles and skills.</p></Definition>
        </Stat>
      </section>
      <CapacityChart view={view} />
      <PeriodTable view={view} />
    </>
  );
}

/** Net capacity against committed demand per team: an SVG with a text equivalent (the table below it holds the same numbers). */
function CapacityChart({ view }: { view: View }) {
  const rows = view.teams.filter((r) => r.deliveryHours != null);
  const max = Math.max(1, ...rows.flatMap((r) => [r.deliveryHours ?? 0, r.committedHours ?? 0]));
  const H = 22, GAP = 16, W = 560, L = 150;
  if (rows.length === 0) return <section className={`${card} p-4 text-sm text-slate-500`}>No team has reportable delivery capacity in this period.</section>;
  return (
    <section aria-labelledby="chart-h" className={`${card} p-4`}>
      <h2 id="chart-h" className="text-sm font-semibold text-slate-900">Delivery capacity and committed demand by team, {view.period.start} to {view.period.end} (hours)</h2>
      <svg role="img" aria-label={`Bar chart in hours. ${rows.map((r) => `${r.team}: delivery capacity ${r.deliveryHours} hours, committed ${r.committedHours ?? "not recorded"}`).join("; ")}.`} viewBox={`0 0 ${W + L + 90} ${rows.length * (2 * H + GAP) + 24}`} className="mt-2 w-full max-w-3xl">
        {rows.map((r, i) => {
          const y = i * (2 * H + GAP) + 8;
          const nw = ((r.deliveryHours ?? 0) / max) * W;
          const cw = r.committedHours == null ? 0 : (r.committedHours / max) * W;
          return (
            <g key={r.team}>
              <text x={L - 8} y={y + H} textAnchor="end" className="fill-slate-700 text-[11px]">{r.team}</text>
              <rect x={L} y={y} width={nw} height={H - 4} className="fill-slate-700" />
              <text x={L + nw + 4} y={y + H - 8} className="fill-slate-700 text-[10px]">{r.status === "incomplete" ? "≥ " : ""}{fmtHours(r.deliveryHours)} delivery</text>
              {r.committedHours == null ? <text x={L} y={y + 2 * H - 8} className="fill-slate-500 text-[10px]">committed: not recorded</text> : <>
                <rect x={L} y={y + H} width={cw} height={H - 4} className="fill-slate-400" style={{ fill: "url(#hatch)" }} />
                <rect x={L} y={y + H} width={cw} height={H - 4} fill="none" className="stroke-slate-700" />
                <text x={L + cw + 4} y={y + 2 * H - 8} className="fill-slate-700 text-[10px]">{fmtHours(r.committedHours)} committed</text></>}
            </g>
          );
        })}
        <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#fff" /><line x1="0" y1="0" x2="0" y2="6" stroke="#475569" strokeWidth="2" /></pattern></defs>
      </svg>
      <p className="mt-1 text-xs text-slate-500">Solid bar: delivery capacity (net available minus non-delivery hours). Hatched bar: committed demand (planned hours). The table below has the same figures.</p>
    </section>
  );
}

function PeriodTable({ view }: { view: View }) {
  const [key, setKey] = useState<SortKey>("team");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const toggle = (k: SortKey) => { if (k === key) setDir(dir === "asc" ? "desc" : "asc"); else { setKey(k); setDir("asc"); } };
  const sorted = view.periods.map((p) => ({ label: p.bucket.label, rows: sortTeamRows(p.rows, key, dir) }));
  const head = (k: SortKey, label: string) => (
    <th scope="col" className={th} aria-sort={key === k ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => toggle(k)} className="inline-flex items-center gap-1 uppercase focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">{label}<span aria-hidden>{key === k ? (dir === "asc" ? "▲" : "▼") : ""}</span></button>
    </th>
  );
  const download = () => {
    const csv = teamPeriodCsv(sorted, { period: view.period, teams: view.filters.teams.length === view.filters.availableTeams.length ? [] : view.filters.teams, roles: view.filters.roles, generatedAt: view.generatedAt });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `workforce-analysis-${view.period.start}-${view.period.end}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <section aria-labelledby="pt-h" className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <h2 id="pt-h" className="text-sm font-semibold text-slate-900">Team by period (hours)</h2>
        <button type="button" className={btn} onClick={download}>Export CSV</button>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <caption className="sr-only">Net available capacity, non-delivery hours, delivery capacity, committed demand and capacity gap per team and period, in hours. Unknown and not comparable values are written out, not shown as zero.</caption>
          <thead className="bg-slate-50"><tr>
            <th scope="col" className={th}>Period</th>{head("team", "Team")}<th scope="col" className={th}>Gross</th><th scope="col" className={th}>Unavailable</th>{head("net", "Net available")}<th scope="col" className={th}>Non-delivery</th>{head("delivery", "Delivery capacity")}{head("committed", "Committed")}{head("gap", "Gap")}{head("confidence", "Confidence")}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {sorted.flatMap((p) => p.rows.map((r) => (
              <tr key={`${p.label}|${r.team}`}>
                <td className={td}>{p.label}</td><th scope="row" className={`${td} font-medium text-slate-900`}>{r.team}</th>
                <td className={td}>{r.status === "suppressed" ? "Suppressed" : fmtHours(r.grossHours)}</td><td className={td}>{r.status === "suppressed" ? "Suppressed" : fmtHours(r.unavailableHours)}</td>
                <td className={td}>{netText(r)}</td><td className={td}>{r.status === "suppressed" ? "Suppressed" : fmtHours(r.nonDeliveryHours)}</td><td className={td}>{deliveryText(r)}</td><td className={td}>{committedText(r)}</td><td className={td}><GapCell gap={r.gap} /></td><td className={td}><ConfidenceBadge level={r.confidence} reasons={r.confidenceReasons} /></td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Teams({ view }: { view: View }) {
  return (
    <section aria-labelledby="teams-h" className="space-y-3">
      <h2 id="teams-h" className="text-sm font-semibold text-slate-900">Workforce distribution and coverage by team, {view.period.start} to {view.period.end}</h2>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {view.teams.map((r) => (
          <article key={r.team} className={`${card} p-4`} aria-label={r.team}>
            <div className="flex items-start justify-between gap-2"><h3 className="font-semibold text-slate-900">{r.team}</h3><ConfidenceBadge level={r.confidence} reasons={r.confidenceReasons} /></div>
            {r.status === "suppressed" ? <p className="mt-2 text-sm text-slate-600">Fewer than 3 people: not reported at your access level.</p> : r.status === "empty" ? <p className="mt-2 text-sm text-slate-600">No members in this period.</p> : (
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                <dt className="text-slate-500">People</dt><dd>{r.members} ({r.completenessPct}% with complete schedule)</dd>
                <dt className="text-slate-500">Gross</dt><dd>{fmtHours(r.grossHours)}</dd>
                <dt className="text-slate-500">Unavailable</dt><dd>{fmtHours(r.unavailableHours)}</dd>
                <dt className="text-slate-500">Net available</dt><dd>{netText(r)}</dd>
                <dt className="text-slate-500">Non-delivery</dt><dd>{fmtHours(r.nonDeliveryHours)}</dd>
                <dt className="text-slate-500">Delivery capacity</dt><dd>{deliveryText(r)}</dd>
                <dt className="text-slate-500">Committed</dt><dd>{committedText(r)}</dd>
                <dt className="text-slate-500">Gap</dt><dd><GapCell gap={r.gap} /></dd>
              </dl>
            )}
            {r.confidenceReasons.length > 0 && r.status !== "suppressed" && <ul className="mt-2 list-disc pl-5 text-xs text-slate-500">{r.confidenceReasons.map((x) => <li key={x}>{x}</li>)}</ul>}
            {r.sources.length > 0 && <p className="mt-1 text-xs text-slate-500">Sources: {r.sources.join(", ")}</p>}
          </article>
        ))}
      </div>
    </section>
  );
}
