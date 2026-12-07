"use client";

import { useMemo, useState } from "react";
import { DEFINITIONS, type PrFlowSummary } from "@/lib/delivery/prflow/engine";
import type { PrRow } from "@/lib/delivery/prflow/drilldown";
import { defaultFilters, fmtHours, fmtNum, fmtPct, queryOf, validPeriod, type Filters } from "./shared";
import { btn, CoverageStrip, Explanations, ErrorBox, FilterBar, Histogram, MeasuredValue, Pager, Section, Skeleton, Tile, TrendBars, Unavailable, useRemote, type Options } from "./ui";
import { FunnelList, PrEvidenceTable, RepositoryTable } from "./PrTables";

type Summary = { summary: PrFlowSummary; truncated: boolean; options: Options; restricted: boolean; capabilities: { evidence: boolean } };
type Drill = { rows: PrRow[]; total: number; page: number; pageSize: number; pages: number; truncated: boolean };

const EXPLAIN = ["counting", "funnel", "first_review", "reviewer_wait", "author_response", "time_in_review", "cycle_time", "open_age", "iterations", "throughput", "abandonment", "size", "bottleneck", "aging"];

function AgingTable({ filters, nonce }: { filters: Filters; nonce: number }) {
  const [kind, setKind] = useState<"awaiting" | "open">("awaiting");
  const [page, setPage] = useState(1);
  const url = `/api/performance/delivery/prs/drilldown?${queryOf(filters, { kind, page, pageSize: 25 })}`;
  const r = useRemote<Drill>(url, nonce);
  return (
    <Section title="Aging pull requests" id="aging-table" note="Open PRs, oldest first. Evidence rows show a person's handle only where you are allowed to see them; nothing here ranks people.">
      <div className="mb-3 flex gap-2" role="group" aria-label="Which pull requests">
        {(["awaiting", "open"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} className={`${btn} ${kind === k ? "border-slate-700 bg-slate-100 font-medium" : ""}`} onClick={() => { setKind(k); setPage(1); }}>{k === "awaiting" ? "Awaiting first review" : "All open"}</button>)}
      </div>
      {r.status === "loading" ? <div role="status" aria-label="Loading pull requests" className="h-24 animate-pulse rounded-lg bg-slate-100" /> : r.status === "error" ? <ErrorBox message={r.message} /> : (
        <>
          <PrEvidenceTable rows={r.data.rows} caption={kind === "awaiting" ? "Open pull requests awaiting a first review, oldest first" : "Open pull requests, oldest first"} />
          <Pager page={r.data.page} pages={r.data.pages} total={r.data.total} pageSize={r.data.pageSize} onPage={setPage} />
          {r.data.truncated ? <p className="mt-2 text-xs text-amber-800">The period holds more pull requests than can be analysed at once; this list is incomplete.</p> : null}
        </>
      )}
    </Section>
  );
}

export default function PrFlowView() {
  const [filters, setFilters] = useState<Filters>(() => defaultFilters());
  const [nonce, setNonce] = useState(0);
  const error = validPeriod(filters);
  const url = error ? null : `/api/performance/delivery/prs?${queryOf(filters)}`;
  const r = useRemote<Summary>(url, nonce);
  const options = r.status === "ok" ? r.data.options : null;
  const defs = useMemo(() => EXPLAIN.map((k) => ({ key: k, ...DEFINITIONS[k] })), []);

  return (
    <div className="mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">PR &amp; Review Flow</h1>
        <p className="mt-1 text-sm text-slate-600">How pull requests move from open to merged, per repository. Review waiting is shown for the repository as a whole; it is never attributed to a person.</p>
      </header>
      <FilterBar value={filters} onChange={(f) => { setFilters(f); }} options={options} error={error} />
      {error ? null : r.status === "loading" ? <Skeleton label="Loading PR and review flow" /> : r.status === "error" ? (
        r.code === 404 ? <Unavailable title="PR & Review Flow is not available">This feature is switched off or the selection no longer exists. An administrator can turn delivery metrics on in Settings.</Unavailable> : <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
      ) : <Body d={r.data} filters={filters} nonce={nonce} />}
      <Explanations items={defs} />
    </div>
  );
}

export function Body({ d, filters, nonce }: { d: Summary; filters: Filters; nonce: number }) {
  const s = d.summary;
  if (s.repositoriesInView === 0) return <Unavailable title="No repositories in view">There are no repositories to show for this selection{d.restricted ? " within your access" : ""}. Change the repository or squad filter.</Unavailable>;
  if (s.coverage.overall === "unavailable") return (
    <div className="space-y-4">
      <CoverageStrip evidence={s.coverage.overall} counts={s.coverage.pullRequests} label="Pull request data" excluded={s.excludedRepositories} />
      <Unavailable title="Pull request data is unavailable">Pull requests and their review events have not been fetched for the repositories in view, so no figure can be given. Nothing here means zero. An administrator can run delivery ingestion.</Unavailable>
    </div>
  );
  const f = s.funnel;
  return (
    <div className="space-y-4">
      <CoverageStrip evidence={s.coverage.overall} counts={s.coverage.pullRequests} label="Pull request data" excluded={s.excludedRepositories} />
      {d.truncated ? <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">This selection holds more pull requests than can be analysed at once, so figures are incomplete. Narrow the period or repository.</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Opened" value={f.opened} sub={`${f.stillOpen} still open, ${f.draftOpen} of them drafts`} evidence={s.coverage.overall} />
        <Tile label="Merged" value={s.throughput.total.status === "ok" ? s.throughput.total.value : "Unknown"} sub="merged in the period" evidence={s.coverage.overall} />
        <Tile label="Closed without merge" value={<MeasuredValue m={s.abandonment.closedUnmerged} fmt={fmtNum} />} sub={<>share of closed: <MeasuredValue m={s.abandonment.share} fmt={fmtPct} /></>} />
        <Tile label="Open now" value={s.openNow} sub={`${s.awaitingNow} awaiting a first review`} />
        <Tile label="Time to first review" value={<MeasuredValue m={s.firstReview.value.status === "ok" ? { status: "ok", value: s.firstReview.value.value.p50 } : s.firstReview.value} fmt={fmtHours} evidence={s.firstReview.evidence} />} sub={s.firstReview.value.status === "ok" ? `median, 90th percentile ${fmtHours(s.firstReview.value.value.p90)}, ${s.firstReview.n} PRs` : s.firstReview.value.reason} />
        <Tile label="Open to merge" value={<MeasuredValue m={s.openToMerge.value.status === "ok" ? { status: "ok", value: s.openToMerge.value.value.p50 } : s.openToMerge.value} fmt={fmtHours} />} sub={s.openToMerge.value.status === "ok" ? `median, 90th percentile ${fmtHours(s.openToMerge.value.value.p90)}` : s.openToMerge.value.reason} />
        <Tile label="Time in review" value={<MeasuredValue m={s.timeInReview.value.status === "ok" ? { status: "ok", value: s.timeInReview.value.value.p50 } : s.timeInReview.value} fmt={fmtHours} />} sub={s.timeInReview.value.status === "ok" ? "median, first review to merge or close" : s.timeInReview.value.reason} />
        <Tile label="Review rounds" value={<MeasuredValue m={s.iterations.value.status === "ok" ? { status: "ok", value: s.iterations.value.value.p50 } : s.iterations.value} fmt={fmtNum} />} sub={s.iterations.value.status === "ok" ? `median; changes-requested reviews + 1` : s.iterations.value.reason} />
      </div>
      <Section title="Funnel" id="funnel" note={DEFINITIONS.funnel.limitation}><FunnelList funnel={f} /></Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Time to first review" id="wait-hist" note={`Distribution over PRs with a measured first review (${s.firstReview.n}). ${s.firstReview.unknownCount > 0 ? `${s.firstReview.unknownCount} PRs are Unknown (review history unavailable) and left out.` : ""}`}>
          <Histogram title="PRs by time to first review" buckets={s.firstReviewHistogram} empty="No PR in this period has a measured first review." />
        </Section>
        <Section title="Where the waiting happens" id="split" note="Repository-level only. Where events cannot split the wait, only the undivided time is shown.">
          <dl className="space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><dt>Waiting for a reviewer (median)</dt><dd><MeasuredValue m={s.reviewerWait.value.status === "ok" ? { status: "ok", value: s.reviewerWait.value.value.p50 } : s.reviewerWait.value} fmt={fmtHours} evidence={s.reviewerWait.evidence} /></dd></div>
            <div className="flex flex-wrap justify-between gap-2"><dt>Waiting for the author (median)</dt><dd><MeasuredValue m={s.authorResponse.value.status === "ok" ? { status: "ok", value: s.authorResponse.value.value.p50 } : s.authorResponse.value} fmt={fmtHours} evidence={s.authorResponse.evidence} /></dd></div>
            <div className="flex flex-wrap justify-between gap-2"><dt>Undivided: ready to merge or close (median)</dt><dd><MeasuredValue m={s.undividedWait.value.status === "ok" ? { status: "ok", value: s.undividedWait.value.value.p50 } : s.undividedWait.value} fmt={fmtHours} /></dd></div>
          </dl>
          {s.splitReason ? <p className="mt-2 text-xs text-slate-600">{s.splitReason}</p> : null}
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Review bottleneck indicators" id="bottleneck" note={DEFINITIONS.bottleneck.limitation}>
          <ul className="space-y-2 text-sm">
            {s.bottleneck.thresholds.map((t) => <li key={t.hours} className="flex flex-wrap justify-between gap-2"><span>Waiting more than {t.hours} h for a first review</span><span><MeasuredValue m={t.share} fmt={fmtPct} /> <span className="text-xs text-slate-500">({t.exceeding} of {t.of})</span></span></li>)}
          </ul>
          {s.bottleneck.unknown > 0 ? <p className="mt-2 text-xs text-slate-600">{s.bottleneck.unknown} PRs have Unknown review history and are not in these shares.</p> : null}
        </Section>
        <Section title="Open PRs awaiting review, by age" id="aging" note={`${s.bottleneck.agingTotal} PRs are open, not drafts and have no qualifying review yet.`}>
          <Histogram title="Awaiting review by waiting time" buckets={s.bottleneck.aging} empty="No open PR is currently awaiting a first review." />
        </Section>
      </div>
      {d.capabilities.evidence ? <AgingTable filters={filters} nonce={nonce} /> : <Section title="Aging pull requests" id="aging-table"><p className="text-sm text-slate-600">Individual pull requests are shown only to viewers with evidence access. The aggregate figures above are unaffected.</p></Section>}
      <Section title="Repository comparison" id="repos" note="Alphabetical. Repository level only; no person is ranked or named. Cells with too little data are Unknown."><RepositoryTable rows={s.repositories} /></Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={`Throughput (merged per ${s.throughput.bucket})`} id="throughput" note={DEFINITIONS.throughput.limitation}>
          <TrendBars title={`PRs merged per ${s.throughput.bucket}`} labels={s.throughput.points.map((p) => p.label)} values={s.throughput.points.map((p) => p.merged)} partial={s.throughput.points.map((p) => p.partial)} />
        </Section>
        <Section title="Change size" id="size" note={`${DEFINITIONS.size.limitation} ${s.size.unknown} PRs have no line counts (Unknown).`}>
          <Histogram title="PRs opened by change size (additions + deletions)" buckets={s.size.buckets} empty="No PR opened in this period has line counts." />
        </Section>
      </div>
      <Section title="Closed without merge" id="abandonment" note={DEFINITIONS.abandonment.limitation}>
        <p className="text-sm">Median age at close: <MeasuredValue m={s.abandonment.ageAtClose.value.status === "ok" ? { status: "ok", value: s.abandonment.ageAtClose.value.value.p50 } : s.abandonment.ageAtClose.value} fmt={fmtHours} />. PRs closed in the period: {s.abandonment.closedTotal}. Closed with no recorded review: {s.unreviewedClosed}.</p>
      </Section>
    </div>
  );
}
