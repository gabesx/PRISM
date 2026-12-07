"use client";

import { useMemo, useState } from "react";
import { DEFINITIONS, type CiSummary } from "@/lib/delivery/cicd/engine";
import type { CiRow } from "@/lib/delivery/cicd/drilldown";
import { defaultFilters, fmtHours, fmtMinutes, fmtNum, fmtPct, queryOf, validPeriod, type Filters } from "../prs/shared";
import { btn, CoverageStrip, ErrorBox, Explanations, FilterBar, MeasuredValue, Pager, Section, Skeleton, Tile, TrendBars, TrendLines, Unavailable, useRemote, type Options } from "../prs/ui";
import { BottleneckTables, CiEvidenceTable, FlakyTable, RepeatedTable, RepoCiTable } from "./CiTables";

type Summary = { summary: CiSummary; truncated: boolean; options: Options; restricted: boolean; capabilities: { evidence: boolean } };
type Drill = { rows: CiRow[]; total: number; page: number; pageSize: number; pages: number; truncated: boolean };

const EXPLAIN = ["success_rate", "duration", "queue", "retries", "repeated_failures", "flaky", "bottlenecks", "freshness"];
const KINDS = [["failures", "Failed attempts"], ["slow", "Slowest runs"], ["retries", "Retried runs"]] as const;

function RunsTable({ filters, nonce }: { filters: Filters; nonce: number }) {
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>("failures");
  const [page, setPage] = useState(1);
  const r = useRemote<Drill>(`/api/performance/delivery/ci/drilldown?${queryOf(filters, { kind, page, pageSize: 25 })}`, nonce);
  return (
    <Section title="Pipeline runs (evidence)" id="runs" note="One row per attempt. Runs carry no author, and nothing here is an incident.">
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Which runs">
        {KINDS.map(([k, label]) => <button key={k} type="button" aria-pressed={kind === k} className={`${btn} ${kind === k ? "border-slate-700 bg-slate-100 font-medium" : ""}`} onClick={() => { setKind(k); setPage(1); }}>{label}</button>)}
      </div>
      {r.status === "loading" ? <div role="status" aria-label="Loading pipeline runs" className="h-24 animate-pulse rounded-lg bg-slate-100" /> : r.status === "error" ? <ErrorBox message={r.message} /> : (
        <>
          <CiEvidenceTable rows={r.data.rows} caption={KINDS.find((k) => k[0] === kind)?.[1] ?? "Pipeline runs"} />
          <Pager page={r.data.page} pages={r.data.pages} total={r.data.total} pageSize={r.data.pageSize} onPage={setPage} />
        </>
      )}
    </Section>
  );
}

export default function CiHealthView() {
  const [filters, setFilters] = useState<Filters>(() => defaultFilters());
  const [nonce, setNonce] = useState(0);
  const error = validPeriod(filters);
  const r = useRemote<Summary>(error ? null : `/api/performance/delivery/ci?${queryOf(filters)}`, nonce);
  const defs = useMemo(() => EXPLAIN.map((k) => ({ key: k, ...DEFINITIONS[k] })), []);
  return (
    <div className="mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">CI/CD Health</h1>
        <p className="mt-1 text-sm text-slate-600">How reliable and fast the pipelines are, per repository and workflow. A failing pipeline is not an incident, and no test or person is named.</p>
      </header>
      <FilterBar value={filters} onChange={setFilters} options={r.status === "ok" ? r.data.options : null} error={error} />
      {error ? null : r.status === "loading" ? <Skeleton label="Loading CI/CD health" /> : r.status === "error" ? (
        r.code === 404 ? <Unavailable title="CI/CD Health is not available">This feature is switched off or the selection no longer exists. An administrator can turn delivery metrics on in Settings.</Unavailable> : <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
      ) : <Body d={r.data} filters={filters} nonce={nonce} />}
      <Explanations items={defs} />
    </div>
  );
}

const p50 = <T extends { p50: number }>(m: { status: "ok"; value: T } | { status: "unknown"; reason: string }) => (m.status === "ok" ? ({ status: "ok", value: m.value.p50 } as const) : m);

export function Body({ d, filters, nonce }: { d: Summary; filters: Filters; nonce: number }) {
  const s = d.summary;
  if (s.repositoriesInView === 0) return <Unavailable title="No repositories in view">There are no repositories to show for this selection{d.restricted ? " within your access" : ""}. Change the repository or squad filter.</Unavailable>;
  if (s.coverage.overall === "unavailable") return (
    <div className="space-y-4">
      <CoverageStrip evidence={s.coverage.overall} counts={s.coverage.pipelines} label="Pipeline data" excluded={s.excludedRepositories} />
      <Unavailable title="Pipeline data is unavailable">Pipeline runs have not been fetched for the repositories in view, so no figure can be given. This is not a sign of healthy pipelines, and nothing here means zero.</Unavailable>
    </div>
  );
  const labels = s.trend.points.map((p) => p.label);
  const vals = (f: (p: (typeof s.trend.points)[number]) => number | null) => s.trend.points.map(f);
  const ok = (m: { status: string; value?: number }) => (m.status === "ok" ? (m.value as number) : null);
  const fresh = s.freshness;
  return (
    <div className="space-y-4">
      <CoverageStrip evidence={s.coverage.overall} counts={s.coverage.pipelines} label="Pipeline data" excluded={s.excludedRepositories} />
      <Section title="Freshness" id="freshness" note={DEFINITIONS.freshness.limitation}>
        <p className="text-sm">Oldest successful fetch: <MeasuredValue m={fresh.oldestFetchHours} fmt={fmtHours} /> ago. Most recent run: <MeasuredValue m={fresh.newestRunHoursAgo} fmt={fmtHours} /> ago.</p>
        <div className="relative mt-2 overflow-x-auto"><table className="min-w-full text-left text-sm"><caption className="sr-only">Freshness by repository</caption>
          <thead><tr><th scope="col" className="px-3 py-1 text-xs font-semibold uppercase text-slate-500">Repository</th><th scope="col" className="px-3 py-1 text-xs font-semibold uppercase text-slate-500">Since last fetch</th><th scope="col" className="px-3 py-1 text-xs font-semibold uppercase text-slate-500">Since last run</th></tr></thead>
          <tbody>{fresh.repositories.map((r) => <tr key={r.repositoryId} className="border-t border-slate-100"><th scope="row" className="px-3 py-1 font-normal">{r.repository}</th><td className="px-3 py-1"><MeasuredValue m={r.hoursSinceFetch} fmt={fmtHours} /></td><td className="px-3 py-1"><MeasuredValue m={r.hoursSinceLastRun} fmt={fmtHours} /></td></tr>)}</tbody></table></div>
      </Section>
      {d.truncated ? <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">This selection holds more runs than can be analysed at once, so figures are incomplete. Narrow the period or repository.</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Success rate" value={<MeasuredValue m={s.successRate.value.status === "ok" ? { status: "ok", value: s.successRate.value.value.rate } : s.successRate.value} fmt={fmtPct} evidence={s.successRate.evidence} />}
          sub={s.successRate.value.status === "ok" ? `${s.successRate.value.value.success} of ${s.successRate.value.value.denominator} completed attempts` : s.successRate.value.reason} />
        <Tile label="Duration" value={<MeasuredValue m={p50(s.duration.value)} fmt={fmtMinutes} />} sub={s.duration.value.status === "ok" ? `median, 90th percentile ${fmtMinutes(s.duration.value.value.p90)}` : s.duration.value.reason} />
        <Tile label="Queue time" value={<MeasuredValue m={p50(s.queue.value)} fmt={fmtMinutes} />} sub={s.queue.value.status === "ok" ? `median, 90th percentile ${fmtMinutes(s.queue.value.value.p90)}` : s.queue.value.reason} />
        <Tile label="Retried runs" value={<MeasuredValue m={s.retries.share} fmt={fmtPct} />} sub={s.retries.attemptsPerRun.status === "ok" ? `${fmtNum(s.retries.attemptsPerRun.value)} attempts per run` : s.retries.attemptsPerRun.reason} />
      </div>
      <Section title="Attempt outcomes" id="outcomes" note="Cancelled, skipped, neutral, stale and action-required attempts are not in the success rate.">
        <p className="text-sm">{s.overview.attempts} attempts: {s.overview.success} succeeded, {s.overview.failed} failed or timed out, {s.overview.inProgress} not finished. Not counted: {Object.entries(s.overview.excluded).map(([k, n]) => `${k.replace("_", " ")} ${n}`).join(", ")}.</p>
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={`Success rate by ${s.trend.bucket}`} id="trend-rate" note="Periods with too few attempts are Unknown and left as gaps.">
          <TrendLines title="Success rate" labels={labels} series={[{ name: "Success rate", values: vals((p) => ok(p.successRate)) }]} format={(v) => fmtPct(v)} />
        </Section>
        <Section title={`Duration by ${s.trend.bucket}`} id="trend-duration">
          <TrendLines title="Duration" labels={labels} series={[{ name: "Median", values: vals((p) => ok(p.durationP50)) }, { name: "90th percentile", dash: true, values: vals((p) => ok(p.durationP90)) }]} format={fmtMinutes} />
        </Section>
      </div>
      <Section title={`Failures by ${s.trend.bucket}`} id="trend-failures"><TrendBars title="Failed attempts" labels={labels} values={s.trend.points.map((p) => p.failed)} partial={s.trend.points.map((p) => p.partial)} /></Section>
      <Section title="Bottlenecks" id="bottlenecks" note={DEFINITIONS.bottlenecks.limitation}><BottleneckTables workflows={s.bottlenecks.slowestWorkflows} jobs={s.bottlenecks.slowestJobs} queue={s.bottlenecks.longestQueue} /></Section>
      <Section title="Flaky pipeline candidates" id="flaky" note={DEFINITIONS.flaky.formula}><FlakyTable rows={s.flaky.candidates} minCommits={s.flaky.minCommits} singleOccurrences={s.flaky.singleOccurrences} /></Section>
      <Section title="Repeated failures" id="repeated" note={DEFINITIONS.repeated_failures.limitation}><RepeatedTable rows={s.repeatedFailures} n={s.params.repeatedFailureRuns} /></Section>
      <Section title="By repository" id="repos" note="Alphabetical; repository level only."><RepoCiTable rows={s.byRepository} /></Section>
      {d.capabilities.evidence ? <RunsTable filters={filters} nonce={nonce} /> : <Section title="Pipeline runs (evidence)" id="runs"><p className="text-sm text-slate-600">Individual runs are shown only to viewers with evidence access. The aggregates above are unaffected.</p></Section>}
    </div>
  );
}
