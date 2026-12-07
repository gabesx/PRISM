"use client";

import { useState } from "react";
import { OUTCOME_LABEL, type Outcome, type ResultStatus, type TcmsAvailability, type TcmsProgress, type TcmsRequirementSummary, type TcmsSection as Section_ } from "@/lib/quality/testcoverage/tcmsEvidence";
import type { Measured } from "@/lib/quality/types";
import { btn, card, ErrorBox, MeasuredValue, Section, Tile, td, th, useRemote } from "@/components/performance/delivery/prs/ui";
import { EVIDENCE_CLASS, EVIDENCE_TEXT, EVIDENCE_TITLE, fmtCount, fmtDateTime, fmtPct, queryOf, type CoverageFilters } from "./shared";

// The TCMS part of Test Coverage. TCMS is a separate system with its own denominator, so nothing here is merged into the Jira-based figures above it:
// it has its own source line, freshness, and loading / error / warming / stale / partial states.

type Payload = { tcms: Section_; truncated: boolean };

const Pct = ({ m }: { m: Measured<number> }) => <MeasuredValue m={m} fmt={fmtPct} />;

export function ageText(seconds: number): string {
  if (seconds < 90) return "just now";
  const m = Math.round(seconds / 60);
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
}

const SOURCE_TEXT = { live: "read from TCMS just now", cache: "from the cache", last_good: "last copy kept by this server" } as const;

/** The shared badge texts name Jira as the source; these figures come from TCMS, so the tooltip must say so. */
const TCMS_TITLE: Partial<Record<keyof typeof EVIDENCE_TEXT, string>> = { observed: "Read from TCMS test cases and test runs. The requirement link is the Jira key a person typed on each test case.", incomplete: "Computed from partial TCMS data; the real value may differ." };
function Badge({ evidence }: { evidence: keyof typeof EVIDENCE_TEXT }) {
  return <span title={TCMS_TITLE[evidence] ?? EVIDENCE_TITLE[evidence]} data-evidence={evidence} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${EVIDENCE_CLASS[evidence]}`}>{EVIDENCE_TEXT[evidence]}</span>;
}

export function Freshness({ a, onRefresh }: { a: TcmsAvailability; onRefresh: () => void }) {
  const f = a.freshness;
  return (
    <div className="space-y-2" data-testid="tcms-freshness">
      {f ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
          <span>Source: TCMS test cases and test runs.</span>
          <span data-testid="tcms-updated">Updated {fmtDateTime(f.fetchedAt)} ({ageText(f.ageSeconds)}, {SOURCE_TEXT[f.source]}).</span>
          <span>Cache: {f.cacheStore === "redis" ? "shared Redis" : "this server's memory"}, refreshed every 15 minutes.</span>
          {a.canRefresh ? <button type="button" className={btn} onClick={onRefresh}>Refresh from TCMS</button> : null}
        </p>
      ) : null}
      {a.state === "stale" ? <p role="status" data-warning="tcms_stale" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{a.reason} TCMS figures below may be out of date; Jira figures are not affected.</p> : null}
      {a.partial.length ? <ul aria-label="TCMS data that is incomplete" className="space-y-1">{a.partial.map((p) => <li key={p} role="status" data-warning="tcms_partial" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{p}</li>)}</ul> : null}
    </div>
  );
}

const OUTCOME_STYLE: Record<Outcome, { cls: string; style?: React.CSSProperties }> = {
  passed: { cls: "bg-slate-700" },
  partly_passed: { cls: "bg-slate-500" },
  failed: { cls: "bg-rose-300", style: { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 3px, rgb(159 18 57) 3px 4px)" } },
  not_executed: { cls: "bg-slate-300", style: { backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgb(71 85 105) 4px 5px)" } },
  no_case: { cls: "bg-white" },
};

export function OutcomeChart({ outcomes, total }: { outcomes: Record<Outcome, number>; total: number }) {
  const order: Outcome[] = ["passed", "partly_passed", "failed", "not_executed", "no_case"];
  const summary = `Requirements by TCMS result: ${order.map((o) => `${OUTCOME_LABEL[o]} ${outcomes[o]}`).join(", ")}, of ${total}.`;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium text-slate-800">Requirements by the latest result of their TCMS tests</figcaption>
      <div role="img" aria-label={summary} className="mt-2 flex h-6 w-full overflow-hidden rounded border border-slate-600">
        {order.map((o) => (outcomes[o] > 0 ? <div key={o} data-outcome={o} className={`${OUTCOME_STYLE[o].cls} border-r border-slate-600 last:border-r-0`} style={{ width: `${(outcomes[o] / total) * 100}%`, ...OUTCOME_STYLE[o].style }} /> : null))}
      </div>
      <div className="relative mt-2 overflow-x-auto">
        <table className="min-w-full text-left">
          <caption className="sr-only">Values behind the TCMS chart</caption>
          <thead><tr><th scope="col" className={th}>Outcome</th><th scope="col" className={th}>Requirements</th><th scope="col" className={th}>Share</th></tr></thead>
          <tbody>
            {order.map((o) => <tr key={o} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}><span aria-hidden="true" className={`mr-2 inline-block h-3 w-3 border border-slate-600 align-middle ${OUTCOME_STYLE[o].cls}`} style={OUTCOME_STYLE[o].style} />{OUTCOME_LABEL[o]}</th><td className={td}>{outcomes[o]}</td><td className={td}>{fmtPct(outcomes[o] / total)}</td></tr>)}
            <tr className="border-t border-slate-300 font-medium"><th scope="row" className={td}>Requirements in TCMS-covered projects</th><td className={td}>{total}</td><td className={td}>100%</td></tr>
          </tbody>
        </table>
      </div>
    </figure>
  );
}

export function RequirementsPanel({ r }: { r: TcmsRequirementSummary }) {
  if (r.state === "unknown") {
    return <div role="status" data-testid="tcms-requirements" className="rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700"><p className="font-medium">Unknown</p><p className="mt-1">{r.reason}</p><p className="mt-1 text-xs text-slate-600">This is not 0%: nothing can be stated, so nothing is shown as untested.</p></div>;
  }
  return (
    <div className="space-y-3" data-testid="tcms-requirements">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Tile label="Requirements TCMS can speak for" value={r.inReach} sub={`eligible requirements you can see in ${r.tcmsProjects.join(", ")}`} />
        <Tile label="Requirement coverage: has a TCMS test case" value={<Pct m={r.design} />} sub={r.withCase !== null ? `${r.withCase} of ${r.inReach} named by a TCMS test case` : undefined} />
        <Tile label="Execution evidence: a linked test ran" value={<Pct m={r.execution} />} sub={r.executed !== null ? `${r.executed} of ${r.inReach} have a linked test whose latest result is passed or failed` : "no test run result could be read"} />
      </div>
      <p className="text-xs text-slate-600">Evidence: <Badge evidence={r.evidence} /> The match uses the Jira key a person typed on each TCMS test case, exactly. A test case on an Epic does not cover its stories, and a case with no readable key covers nothing. Having a test case is requirement coverage; a linked test having run is execution evidence; neither says the requirement works.</p>
      {r.outcomes ? <OutcomeChart outcomes={r.outcomes} total={r.inReach} /> : <p role="status" className="rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700">Execution evidence is Unknown: no TCMS test run result could be read, so the linked requirements are not shown as executed or as not executed.</p>}
      <ul className="space-y-1 text-xs text-slate-600">
        {r.outOfReach > 0 ? <li>{r.outOfReach} eligible requirement{r.outOfReach === 1 ? "" : "s"} in other projects {r.outOfReach === 1 ? "is" : "are"} not measured here: TCMS has no test case for those projects, which is not the same as having no tests. They are not counted as untested.</li> : null}
        {r.withDeprecatedLabel > 0 ? <li>{r.withDeprecatedLabel} requirement{r.withDeprecatedLabel === 1 ? " is" : "s are"} linked by a test case with a deprecated label. TCMS has no deprecated status and such cases are run, so {r.withDeprecatedLabel === 1 ? "it is" : "they are"} counted; the label is flagged in the list.</li> : null}
      </ul>
    </div>
  );
}

const RESULT_ROWS: { key: ResultStatus; label: string }[] = [{ key: "passed", label: "Passed" }, { key: "failed", label: "Failed" }, { key: "blocked", label: "Blocked" }, { key: "skipped", label: "Skipped" }, { key: "retest", label: "Retest" }, { key: "other", label: "Other status" }];

export function ProgressPanel({ p }: { p: TcmsProgress }) {
  if (p.state === "restricted") return <p data-testid="tcms-progress" className="text-sm text-slate-600">{p.reason}</p>;
  if (p.state === "unknown" || !p.latest) return <div role="status" data-testid="tcms-progress" className="rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700"><p className="font-medium">Unknown</p><p className="mt-1">{p.reason}</p></div>;
  return (
    <div className="space-y-3" data-testid="tcms-progress">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Tile label="Suite progress: cases with a result" value={<Pct m={p.resultRate} />} sub={`${p.withResult} of ${p.cases} TCMS test cases have a result in some run`} />
        <Tile label="Pass rate of latest results" value={<Pct m={p.passRate} />} sub="passed / (passed + failed), each test counted once" />
        <Tile label="Not run" value={fmtCount(p.notRun)} sub={`${p.labelledDeprecated} of ${p.cases} carry a deprecated label and are counted`} />
      </div>
      <div className="relative overflow-x-auto">
        <table className="min-w-full text-left">
          <caption className="sr-only">Latest result of each TCMS test case</caption>
          <thead><tr><th scope="col" className={th}>Latest result</th><th scope="col" className={th}>Test cases</th></tr></thead>
          <tbody>
            {RESULT_ROWS.map((x) => <tr key={x.key} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{x.label}</th><td className={td}>{p.latest?.[x.key]}</td></tr>)}
            <tr className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>Not run in any recorded run</th><td className={td}>{p.notRun}</td></tr>
            <tr className="border-t border-slate-300 font-medium"><th scope="row" className={td}>TCMS test cases</th><td className={td}>{p.cases}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-600">{p.runs ? `Based on ${p.runs.read} test run${p.runs.read === 1 ? "" : "s"}${p.runs.firstAt && p.runs.lastAt ? ` from ${fmtDateTime(p.runs.firstAt).replace(" UTC", "")} to ${fmtDateTime(p.runs.lastAt)}` : ""}; ${p.runs.notUsable} more were pending, aborted or deleted and are ignored.` : ""} <Badge evidence={p.evidence} /> This is the execution progress of the TCMS suite itself. It is not requirement coverage and not tied to any requirement.</p>
    </div>
  );
}

export function TcmsBody({ s, onRefresh }: { s: Section_; onRefresh: () => void }) {
  const a = s.availability;
  if (a.state === "unavailable" || a.state === "warming") {
    return (
      <div className="space-y-2" data-testid="tcms-unavailable">
        <div role="status" className="rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700"><p className="font-medium">{a.state === "warming" ? "Loading TCMS data" : "TCMS figures are unavailable"}</p><p className="mt-1">{a.reason}</p><p className="mt-1 text-xs text-slate-600">The Jira-based figures above are not affected. Nothing here means zero.</p></div>
        {a.state === "warming" || a.canRefresh ? <button type="button" className={btn} onClick={onRefresh}>{a.state === "warming" ? "Check again" : "Try again"}</button> : null}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Freshness a={a} onRefresh={onRefresh} />
      {s.requirements ? <div className={`${card} p-4`}><h3 className="text-sm font-semibold text-slate-900">Requirement coverage and execution evidence from TCMS</h3><div className="mt-3"><RequirementsPanel r={s.requirements} /></div></div> : null}
      {s.progress ? <div className={`${card} p-4`}><h3 className="text-sm font-semibold text-slate-900">TCMS suite execution progress (not requirement coverage)</h3><div className="mt-3"><ProgressPanel p={s.progress} /></div></div> : null}
    </div>
  );
}

/** Fetches the TCMS section with its own state. Mount it with a `key` that changes with the filters so a refresh request never outlives them. */
export default function TcmsSection({ filters, nonce }: { filters: CoverageFilters; nonce: number }) {
  const [state, setState] = useState({ n: 0, refresh: false });
  const url = `/api/performance/quality/coverage/tcms?${queryOf(filters, state.refresh ? { refresh: 1 } : {})}`;
  const r = useRemote<Payload>(url, nonce * 1000 + state.n);
  const retry = () => setState((s) => ({ n: s.n + 1, refresh: false }));
  const refresh = () => setState((s) => ({ n: s.n + 1, refresh: true }));
  return (
    <Section title="Test cases and runs in TCMS" id="tcms" note="A separate source: TCMS holds the test cases and how they were last run. Requirement coverage and execution evidence here are matched through the Jira key on each test case, and are never added to the Jira-based figures above. Suite execution progress is separate again.">
      {r.status === "loading" ? <div role="status" aria-label="Loading TCMS data" className="h-32 animate-pulse rounded-lg bg-slate-100" /> : r.status === "error" ? <ErrorBox message={r.message} onRetry={retry} /> : <TcmsBody s={r.data.tcms} onRefresh={refresh} />}
    </Section>
  );
}
