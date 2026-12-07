"use client";

import { useState } from "react";
import { DEFINITIONS } from "@/lib/quality/defects/engine";
import type { DefectRow } from "@/lib/quality/defects/drilldown";
import { defaultDefectFilters, fmtDay, fmtDays, fmtNum, fmtPct, queryOf, validPeriod, type DefectFilters, type Summary } from "./shared";
import { QTile, ClassifyDialog, DrillSection, FunnelList, Notice, PatternTable, QEvidence, ReleaseTable, StageBuckets, type ClassifyTarget } from "./Panels";
import { card, ErrorBox, field, Histogram, MeasuredValue, Section, Skeleton, TrendBars, TrendLines, Unavailable, useRemote } from "@/components/performance/delivery/prs/ui";

const EXPLAIN = ["defect_set", "volume", "severity", "aging", "resolution_time", "reopen_rate", "discovery", "escapes", "escape_rate", "density", "patterns", "funnel", "release_comparison"];

function FilterBar({ value, onChange, options, error }: { value: DefectFilters; onChange: (f: DefectFilters) => void; options: Summary["options"] | null; error: string | null }) {
  const [draft, setDraft] = useState(value);
  const set = (p: Partial<DefectFilters>) => { const n = { ...draft, ...p }; setDraft(n); if (!validPeriod(n)) onChange(n); };
  return (
    <form className="flex flex-wrap items-end gap-3" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
      <label className="text-xs font-medium text-slate-600">From<input type="date" className={`${field} mt-1 block`} value={draft.from} onChange={(e) => set({ from: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">To<input type="date" className={`${field} mt-1 block`} value={draft.to} onChange={(e) => set({ to: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">Project
        <select className={`${field} mt-1 block max-w-[12rem]`} value={draft.project} onChange={(e) => set({ project: e.target.value })}>
          <option value="">All visible projects</option>
          {(options?.projects ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-slate-600">Squad (assignee&apos;s squad)
        <select className={`${field} mt-1 block max-w-[12rem]`} value={draft.squad} onChange={(e) => set({ squad: e.target.value })}>
          <option value="">All squads</option>
          {(options?.squads ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-slate-600">Release
        <select className={`${field} mt-1 block max-w-[14rem]`} value={draft.release} onChange={(e) => set({ release: e.target.value })}>
          <option value="">All releases</option>
          {(options?.releases ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
    </form>
  );
}

export default function DefectsView({ initial }: { initial?: DefectFilters } = {}) {
  const [filters, setFilters] = useState<DefectFilters>(() => initial ?? defaultDefectFilters());
  const [nonce, setNonce] = useState(0);
  const error = validPeriod(filters);
  const url = error ? null : `/api/performance/quality/defects?${queryOf(filters)}`;
  const r = useRemote<Summary>(url, nonce);
  const options = r.status === "ok" ? r.data.options : null;
  return (
    <div className="mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Defect &amp; Escape Intelligence</h1>
        <p className="mt-1 text-sm text-slate-600">How defects are found, how long they live, whether they come back and which reach production. Discovery is kept apart from escape: only a person&apos;s confirmed classification counts as an escape. Nothing here ranks people.</p>
      </header>
      <FilterBar value={filters} onChange={setFilters} options={options} error={error} />
      {error ? null : r.status === "loading" ? <Skeleton label="Loading defect intelligence" /> : r.status === "error" ? (
        r.code === 404 ? <Unavailable title="Defect intelligence is not available">This feature is switched off or the selection no longer exists. An administrator can turn quality metrics on in Settings.</Unavailable> : <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
      ) : <Body d={r.data} filters={filters} nonce={nonce} onChanged={() => setNonce((n) => n + 1)} />}
      <Section title="How these numbers are made" id="explanations" note="Every figure on this page is defined here, with what it leaves out. Thresholds such as the pattern minimum are parameters, not benchmarks.">
        <div className="space-y-2">
          {EXPLAIN.map((k) => { const d = DEFINITIONS[k]; return (
            <details key={k} className="rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer font-medium text-slate-800">{d.label}</summary>
              <dl className="mt-2 space-y-1 text-slate-700">
                <div><dt className="inline font-medium">Formula: </dt><dd className="inline">{d.formula}</dd></div>
                <div><dt className="inline font-medium">Denominator: </dt><dd className="inline">{d.denominator}</dd></div>
                <div><dt className="inline font-medium">Exclusions: </dt><dd className="inline">{d.exclusions}</dd></div>
                <div><dt className="inline font-medium">Evidence: </dt><dd className="inline">{d.evidence}</dd></div>
                <div><dt className="inline font-medium">Limitation: </dt><dd className="inline">{d.limitation}</dd></div>
              </dl>
            </details>
          ); })}
        </div>
      </Section>
    </div>
  );
}

export function Body({ d, filters, nonce, onChanged }: { d: Summary; filters: DefectFilters; nonce: number; onChanged: () => void }) {
  const s = d.summary;
  const [drill, setDrill] = useState<{ kind: string; extra: Record<string, string | number> }>({ kind: "list", extra: {} });
  const [target, setTarget] = useState<ClassifyTarget | null>(null);
  if (!s.available) return <Unavailable title="Defect metrics are unavailable">{s.unavailableReason} Nothing here means zero defects.</Unavailable>;
  const classify = d.capabilities.classify && d.capabilities.evidence; // the dialog reads history, which needs evidence access
  const onClassify = (r: DefectRow) => setTarget({ key: r.key, summary: r.summary, stage: r.stage });
  const labels = s.volume.labels.map((l) => (s.volume.bucket === "day" ? fmtDay(l) : `Wk ${fmtDay(l)}`));
  const res = s.resolution.result;
  const sug = s.suggestions;
  return (
    <div className="space-y-4">
      <div className={`${card} flex flex-wrap items-center gap-x-4 gap-y-2 p-3 text-sm`} data-testid="evidence-strip">
        <span className="font-medium text-slate-800">{s.totals.defects} visible defects</span>
        <QEvidence evidence={s.evidence} />
        <span className="text-xs text-slate-600">{s.totals.createdInPeriod} created in the period, as of {new Date(s.asOf).toISOString().slice(0, 16).replace("T", " ")} UTC.{d.restricted ? " Counts cover only the defects you may see." : ""}</span>
      </div>
      {s.warnings.map((w) => <Notice key={w}>{w}</Notice>)}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <QTile label="Created in period" value={s.totals.createdInPeriod} sub={s.totals.noCreatedDate > 0 ? `${s.totals.noCreatedDate} with no created date are left out` : "observed"} evidence={s.evidence} />
        <QTile label="Open now" value={s.aging.open} sub={`${s.aging.unknownCategory} with an unknown status category are not counted`} />
        <QTile label="Resolution time (median)" value={<MeasuredValue m={res.status === "ok" ? { status: "ok", value: res.value.medianHours } : res} fmt={fmtDays} />} sub={res.status === "ok" ? `90th percentile ${fmtDays(res.value.p90Hours)}, n = ${res.value.n}${s.resolution.smallSample ? ", small sample" : ""}` : res.reason} />
        <QTile label="Reopen rate" value={<MeasuredValue m={s.reopen.rate} fmt={fmtPct} />} sub={s.reopen.rate.status === "ok" ? `${s.reopen.reopened} of ${s.reopen.resolvedWithHistory} resolved with complete history; ${s.reopen.historyUnavailable} history unavailable` : s.reopen.note} evidence={s.reopen.evidence === "unavailable" ? undefined : s.reopen.evidence} />
        <QTile label="Confirmed production escapes" value={s.escapes.confirmed} sub={`${s.escapes.postRelease} post-release discoveries shown separately, ${s.escapes.knownAccepted} known accepted`} evidence="reported" />
        <QTile label="Suggested production impact" value={<MeasuredValue m={sug.status === "ok" ? { status: "ok", value: sug.value.count } : sug} fmt={fmtNum} />} sub={sug.status === "ok" ? "inferred candidates for a person to classify; never counted as escapes" : sug.reason} />
      </div>

      <Section title="Defect volume" id="volume" note={`Created per UTC ${s.volume.bucket}. ${DEFINITIONS.volume.limitation}`}>
        <div className="grid gap-4 lg:grid-cols-2">
          <TrendBars title="Defects created" labels={labels} values={s.volume.total} partial={s.volume.partial} unit=" defects" />
          <TrendLines title="Defects created by severity" labels={labels} series={s.volume.bySeverity.map((x, i) => ({ name: x.name, values: x.values, dash: i % 2 === 1 }))} format={(v) => String(v)} />
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Histogram title="By project" buckets={s.volume.byProject.map((x) => ({ label: x.name, count: x.count }))} empty="No defects created in this period." />
          <Histogram title="By squad (assignee's squad)" buckets={s.volume.bySquad.map((x) => ({ label: x.name, count: x.count }))} empty="No defects created in this period." />
        </div>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Severity distribution" id="severity" note={s.severity.criticalMapped ? "Defects created in the period. Unspecified means Jira holds no severity." : "No severity is mapped as critical, so critical figures are Unknown. Unspecified means Jira holds no severity."}>
          <Histogram title="Defects by severity" buckets={s.severity.buckets.map((x) => ({ label: x.name, count: x.count }))} empty="No defects created in this period." />
        </Section>
        <Section title="Lifecycle funnel" id="funnel" note={DEFINITIONS.funnel.limitation}><FunnelList f={s.funnel} /></Section>
      </div>

      <Section title="Open defect aging" id="aging" note={`As of the as-of instant, all open defects regardless of when they were created. ${DEFINITIONS.aging.limitation}`}>
        <Histogram title="Open defects by age (days)" buckets={s.aging.buckets.map((b) => ({ label: `${b.label} days`, count: b.count }))} empty="No open defects." />
        {s.aging.noCreatedDate > 0 ? <p className="mt-2 text-xs text-amber-800">{s.aging.noCreatedDate} open defects have no usable created date and are not in the age buckets.</p> : null}
        <div className="mt-4 border-t border-slate-100 pt-3" data-testid="critical-aging">
          <h3 className="text-sm font-medium text-slate-800">Critical open defects (listed separately)</h3>
          {s.aging.critical.status === "unknown" ? <p className="mt-1 text-sm"><MeasuredValue m={s.aging.critical} fmt={fmtNum} /> <span className="text-slate-600">{s.aging.critical.reason}</span></p> : (
            <>
              <Histogram title="Critical open defects by age (days)" buckets={s.aging.critical.value.buckets.map((b) => ({ label: `${b.label} days`, count: b.count }))} empty="No critical defect is open." />
              {s.aging.critical.value.keys.length > 0 ? <p className="mt-2 break-words text-xs text-slate-600">Keys: {s.aging.critical.value.keys.join(", ")}{s.aging.critical.value.open > s.aging.critical.value.keys.length ? " and more" : ""}</p> : null}
            </>
          )}
        </div>
      </Section>

      <Section title="Resolution time and reopens" id="resolution" note="Median and 90th percentile, never an average.">
        <dl className="space-y-2 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><dt>Median time to resolve</dt><dd><MeasuredValue m={res.status === "ok" ? { status: "ok", value: res.value.medianHours } : res} fmt={fmtDays} /></dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt>90th percentile</dt><dd><MeasuredValue m={res.status === "ok" ? { status: "ok", value: res.value.p90Hours } : res} fmt={fmtDays} /></dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt>Eligible defects (n)</dt><dd>{res.status === "ok" ? res.value.n : "Unknown"}</dd></div>
        </dl>
        <p className="mt-2 text-xs text-slate-600">Excluded: {s.resolution.excluded.cancelled} cancelled, {s.resolution.excluded.resolvedBeforeCreated} resolved before creation, {s.resolution.excluded.noCreatedDate} with no created date, {s.resolution.excluded.noResolutionDate} Done with no resolution date.{s.resolution.smallSample ? " Small sample: treat the percentiles with caution." : ""}</p>
        <div className="mt-4 border-t border-slate-100 pt-3" data-testid="reopen">
          <h3 className="text-sm font-medium text-slate-800">Reopen rate <QEvidence evidence={s.reopen.evidence} /></h3>
          <p className="mt-1 text-sm"><MeasuredValue m={s.reopen.rate} fmt={fmtPct} /></p>
          <p className="mt-1 text-xs text-slate-600">{s.reopen.note}</p>
          {s.reopen.evidence === "incomplete" ? <p className="mt-1 text-xs text-amber-800">Incomplete history: defects whose Jira changelog was not fully read are counted as history unavailable, and a reopen is never inferred from the current status.</p> : null}
        </div>
      </Section>

      <Section title="Escaped-defect analysis" id="escapes" note="Discovery stage comes from a person's classification. A post-release discovery is not an escape until a person confirms production impact.">
        <StageBuckets s={s.stages} />
        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Histogram title="Confirmed escapes by release" buckets={s.escapes.byRelease.map((x) => ({ label: x.name, count: x.count }))} empty="No confirmed escapes in this period." />
          <Histogram title="Confirmed escapes by squad" buckets={s.escapes.bySquad.map((x) => ({ label: x.name, count: x.count }))} empty="No confirmed escapes in this period." />
          <Histogram title="Confirmed escapes by project" buckets={s.escapes.byProject.map((x) => ({ label: x.name, count: x.count }))} empty="No confirmed escapes in this period." />
        </div>
        <p className="mt-3 text-sm">Share of defects classified: <MeasuredValue m={s.escapes.classifiedShare} fmt={fmtPct} /></p>
        {sug.status === "ok" && sug.value.count > 0 ? (
          <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-950">
            <QEvidence evidence="inferred" /> <strong>{sug.value.count}</strong> unclassified {sug.value.count === 1 ? "defect has" : "defects have"} an incident link ({sug.value.incidentLink}) or a production-impact label ({sug.value.productionLabel}). These are suggestions for a person to classify and are not counted as escapes.
            {d.capabilities.evidence ? <button type="button" className="ml-2 underline" onClick={() => setDrill({ kind: "suggestions", extra: {} })}>List suggestions</button> : null}
          </div>
        ) : null}
      </Section>

      <Section title="Release defect comparison" id="releases" note={DEFINITIONS.release_comparison.limitation}>
        <ReleaseTable rows={s.releases.rows} comparable={s.releases.comparable} limitation={s.releases.limitation} />
      </Section>

      <Section title="Recurring patterns" id="patterns" note={`${s.patterns.note} Minimum ${s.patterns.min} defects.`}>
        <PatternTable patterns={s.patterns.candidates} min={s.patterns.min} canDrill={d.capabilities.evidence} onDrill={(p) => setDrill({ kind: "patterns", extra: { patternKind: p.kind, patternValue: p.value } })} />
      </Section>

      {d.capabilities.evidence ? <DrillSection filters={filters} nonce={nonce} kind={drill.kind} extra={drill.extra} canClassify={classify} onClassify={onClassify} onKind={(k) => setDrill({ kind: k, extra: {} })} /> : (
        <Section title="Evidence drilldown" id="drilldown"><p className="text-sm text-slate-600">Individual defects are available to viewers with evidence access.</p></Section>
      )}
      {target ? <ClassifyDialog target={target} releases={d.options.releases} onClose={() => setTarget(null)} onDone={() => { setTarget(null); onChanged(); }} /> : null}
    </div>
  );
}
