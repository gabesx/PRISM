"use client";

import { useMemo, useState, type ReactNode } from "react";
import { BUCKET_LABEL, DEFINITIONS, type Bucket, type CoverageSummary, type GroupRow, type RequirementRow, type TrendPoint } from "@/lib/quality/testcoverage/engine";
import type { Measured, QualityEvidence } from "@/lib/quality/types";
import { btn, card, ErrorBox, field, MeasuredValue, Pager, Section, Skeleton, td, th, Tile, TrendLines, Unavailable, useRemote } from "@/components/performance/delivery/prs/ui";
import TcmsSection from "./TcmsSection";
import { OUTCOME_LABEL, OUTCOMES, TCMS_DEFINITIONS, TCMS_DEFINITION_KEYS, type TcmsRequirementRow } from "@/lib/quality/testcoverage/tcmsEvidence";
import { emptyFilters, EVIDENCE_CLASS, EVIDENCE_TEXT, EVIDENCE_TITLE, fmtCount, fmtDay, fmtPct, METRIC_LABEL, queryOf, validPeriod, type CoverageFilters } from "./shared";

export type Options = { projects: string[]; squads: string[]; releases: { versionId: number; projectKey: string; name: string; released: boolean }[] };
export type Summary = { summary: CoverageSummary; options: Options; restricted: boolean; release: { id: number; name: string } | null; capabilities: { evidence: boolean; snapshot: boolean } };
type Drill<T> = { rows: T[]; total: number; page: number; pageSize: number; pages: number; truncated: boolean; unavailable?: string | null; restricted?: boolean };

export function QBadge({ evidence }: { evidence: QualityEvidence }) {
  return <span title={EVIDENCE_TITLE[evidence]} data-evidence={evidence} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${EVIDENCE_CLASS[evidence]}`}>{EVIDENCE_TEXT[evidence]}</span>;
}

/** A measured ratio as a percentage, or the spelled-out Unknown with its reason. */
const Pct = ({ m }: { m: Measured<number> }) => <MeasuredValue m={m} fmt={fmtPct} />;

// ---------- requirement coverage chart ----------

const SEGMENTS: { bucket: Bucket; cls: string; style?: React.CSSProperties }[] = [
  { bucket: "executed", cls: "bg-slate-700" },
  { bucket: "planned_only", cls: "bg-slate-300", style: { backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgb(71 85 105) 4px 5px)" } },
  { bucket: "no_evidence", cls: "bg-white" },
];

/** Stacked bar of the three evidence buckets. The label, count and share are printed; a values table is the text alternative. */
export function BucketChart({ buckets, eligible }: { buckets: { noEvidence: number; plannedOnly: number; executed: number }; eligible: number }) {
  const count: Record<Bucket, number> = { executed: buckets.executed, planned_only: buckets.plannedOnly, no_evidence: buckets.noEvidence };
  const summary = `Eligible requirements by evidence: ${SEGMENTS.map((s) => `${BUCKET_LABEL[s.bucket]} ${count[s.bucket]}`).join(", ")}, of ${eligible}.`;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium text-slate-800">Eligible requirements by test evidence</figcaption>
      <div role="img" aria-label={summary} className="mt-2 flex h-6 w-full overflow-hidden rounded border border-slate-600">
        {SEGMENTS.map((s) => (count[s.bucket] > 0 ? <div key={s.bucket} data-bucket={s.bucket} className={`${s.cls} border-r border-slate-600 last:border-r-0`} style={{ width: `${(count[s.bucket] / eligible) * 100}%`, ...s.style }} /> : null))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
        {SEGMENTS.map((s) => <li key={s.bucket}><span aria-hidden="true" className={`mr-1 inline-block h-3 w-3 border border-slate-600 align-middle ${s.cls}`} style={s.style} />{BUCKET_LABEL[s.bucket]}: {count[s.bucket]} ({fmtPct(eligible ? count[s.bucket] / eligible : null)})</li>)}
      </ul>
      <div className="relative mt-2 overflow-x-auto">
        <table className="min-w-full text-left">
          <caption className="sr-only">Values behind the chart</caption>
          <thead><tr><th scope="col" className={th}>Evidence bucket</th><th scope="col" className={th}>Requirements</th><th scope="col" className={th}>Share</th></tr></thead>
          <tbody>
            {SEGMENTS.map((s) => <tr key={s.bucket} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{BUCKET_LABEL[s.bucket]}</th><td className={td}>{count[s.bucket]}</td><td className={td}>{fmtPct(count[s.bucket] / eligible)}</td></tr>)}
            <tr className="border-t border-slate-300 font-medium"><th scope="row" className={td}>Eligible requirements</th><td className={td}>{eligible}</td><td className={td}>100%</td></tr>
          </tbody>
        </table>
      </div>
    </figure>
  );
}

// ---------- tables ----------

export function GroupTable({ title, rows, firstColumn }: { title: string; rows: GroupRow[]; firstColumn: string }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No eligible requirements to group.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">{title}</caption>
        <thead><tr><th scope="col" className={th}>{firstColumn}</th><th scope="col" className={th}>Requirements</th><th scope="col" className={th}>No evidence</th><th scope="col" className={th}>Not shown as executed</th><th scope="col" className={th}>Executed</th><th scope="col" className={th}>Design</th><th scope="col" className={th}>Execution</th></tr></thead>
        <tbody>
          {rows.map((g) => g.suppressed ? (
            <tr key={g.name} className="border-t border-slate-100" data-suppressed="true"><th scope="row" className={`${td} font-normal`}>{g.name}</th><td className={`${td} text-slate-600`} colSpan={6}>Counts suppressed: fewer than 3 requirements are visible to you in this group.</td></tr>
          ) : (
            <tr key={g.name} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{g.name}</th><td className={td}>{g.eligible}</td><td className={td}>{fmtCount(g.noEvidence)}</td><td className={td}>{fmtCount(g.plannedOnly)}</td><td className={td}>{fmtCount(g.executed)}</td><td className={td}><Pct m={g.design} /></td><td className={td}><Pct m={g.execution} /></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RequirementTable({ rows, caption }: { rows: RequirementRow[]; caption: string }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No requirements in this list.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col" className={th}>Key</th><th scope="col" className={th}>Summary</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Squad</th><th scope="col" className={th}>Assignee</th><th scope="col" className={th}>Test cases</th><th scope="col" className={th}>Executed</th><th scope="col" className={th}>Planned</th><th scope="col" className={th}>Bucket</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-slate-100">
              <th scope="row" className={`${td} whitespace-nowrap font-medium`}>{r.key}</th><td className={`${td} max-w-xs truncate`} title={r.summary ?? ""}>{r.summary ?? "-"}</td><td className={td}>{r.status ?? "-"}</td><td className={td}>{r.squad ?? "-"}</td><td className={td}>{r.assigneeName ?? "Unassigned"}</td>
              <td className={td}>{r.testCases}</td><td className={td}>{r.executionsExecuted}</td><td className={td}>{r.executionsPlanned}</td><td className={td}>{r.bucket ? BUCKET_LABEL[r.bucket] : "Unknown"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TcmsRequirementTable({ rows }: { rows: TcmsRequirementRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No requirements in this list.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">Requirements matched to TCMS test cases</caption>
        <thead><tr><th scope="col" className={th}>Key</th><th scope="col" className={th}>Summary</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Squad</th><th scope="col" className={th}>Test cases</th><th scope="col" className={th}>Passed</th><th scope="col" className={th}>Failed</th><th scope="col" className={th}>Other result</th><th scope="col" className={th}>Not run</th><th scope="col" className={th}>Outcome</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-slate-100">
              <th scope="row" className={`${td} whitespace-nowrap font-medium`}>{r.key}</th><td className={`${td} max-w-xs truncate`} title={r.summary ?? ""}>{r.summary ?? "-"}</td><td className={td}>{r.status ?? "-"}</td><td className={td}>{r.squad ?? "-"}</td>
              <td className={td}>{r.cases}{r.labelledDeprecated ? <span className="text-xs text-slate-500"> ({r.labelledDeprecated} labelled deprecated)</span> : null}</td><td className={td}>{r.passed}</td><td className={td}>{r.failed}</td><td className={td}>{r.otherResult}</td><td className={td}>{r.noResult}</td><td className={td}>{r.executionKnown || r.outcome === "no_case" ? OUTCOME_LABEL[r.outcome] : "Unknown (no run result readable)"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ExecRow = { sourceKey: string; subjectKey: string; state: string; executedAt: string | null; linkType: string };
type DefectRow = { defectKey: string; summary: string | null; status: string | null; executionKey: string; subjectKeys: string[] };
type SnapRow = { id: number; testType: string; takenAt: string; planned: number | null; executed: number | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; evidence: string; source: string };

function Rows({ kind, rows }: { kind: string; rows: unknown[] }) {
  if (kind === "requirements" || kind === "untested") return <RequirementTable rows={rows as RequirementRow[]} caption="Requirements" />;
  if (rows.length === 0) return <p className="text-sm text-slate-500">No rows.</p>;
  if (kind === "tcms-requirements") return <TcmsRequirementTable rows={rows as TcmsRequirementRow[]} />;
  const box = (head: string[], body: ReactNode[][], caption: string) => (
    <div className="relative overflow-x-auto"><table className="min-w-full text-left"><caption className="sr-only">{caption}</caption><thead><tr>{head.map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
      <tbody>{body.map((r, i) => <tr key={i} className="border-t border-slate-100">{r.map((c, j) => (j === 0 ? <th key={j} scope="row" className={`${td} whitespace-nowrap font-medium`}>{c}</th> : <td key={j} className={td}>{c}</td>))}</tr>)}</tbody></table></div>
  );
  if (kind === "executions") return box(["Execution", "Requirement", "State", "Executed at", "Link type"], (rows as ExecRow[]).map((r) => [r.sourceKey, r.subjectKey, r.state, r.executedAt ? r.executedAt.slice(0, 10) : "Unknown", r.linkType]), "Test executions linked to requirements");
  if (kind === "defects-found") return box(["Defect", "Summary", "Status", "Found by execution", "Requirements"], (rows as DefectRow[]).map((r) => [r.defectKey, r.summary ?? "-", r.status ?? "-", r.executionKey, r.subjectKeys.join(", ")]), "Defects found by test executions");
  return box(["Taken", "Test type", "Planned", "Executed", "Passed", "Failed", "Blocked", "Skipped", "Evidence"], (rows as SnapRow[]).map((r) => [r.takenAt, r.testType || "All", fmtCount(r.planned), fmtCount(r.executed), fmtCount(r.passed), fmtCount(r.failed), fmtCount(r.blocked), fmtCount(r.skipped), r.evidence]), "Execution snapshots from the linked report");
}

function DrillTable({ kind, bucket, filters, nonce, title, id, note }: { kind: string; bucket: string; filters: CoverageFilters; nonce: number; title: string; id: string; note?: string }) {
  const [page, setPage] = useState(1);
  const url = `/api/performance/quality/coverage/drilldown?${queryOf(filters, { kind, page, pageSize: 25, ...(bucket ? { bucket } : {}) })}`;
  const r = useRemote<Drill<unknown>>(url, nonce);
  return (
    <Section title={title} id={id} note={note}>
      {r.status === "loading" ? <div role="status" aria-label={`Loading ${title}`} className="h-24 animate-pulse rounded-lg bg-slate-100" /> : r.status === "error" ? <ErrorBox message={r.message} /> : r.data.unavailable ? <p className="text-sm text-slate-600">{r.data.unavailable}</p> : r.data.restricted ? <p className="text-sm text-slate-600">Report snapshots are shown to viewers with unrestricted visibility only.</p> : (
        <>
          <Rows kind={kind} rows={r.data.rows} />
          <Pager page={r.data.page} pages={r.data.pages} total={r.data.total} pageSize={r.data.pageSize} onPage={setPage} />
          {r.data.truncated ? <p className="mt-2 text-xs text-amber-800">The selection holds more requirements than can be analysed at once; this list is incomplete.</p> : null}
        </>
      )}
    </Section>
  );
}

const DRILLS: { kind: string; label: string; buckets: { value: string; label: string }[] }[] = [
  { kind: "requirements", label: "Requirements", buckets: [{ value: "", label: "All buckets" }, { value: "no_evidence", label: "No evidence" }, { value: "planned_only", label: "Not shown as executed" }, { value: "executed", label: "Executed" }] },
  { kind: "executions", label: "Test executions", buckets: [{ value: "", label: "Any state" }, { value: "planned", label: "Planned" }, { value: "executed", label: "Executed" }, { value: "unknown", label: "Unknown state" }] },
  { kind: "defects-found", label: "Defects found in testing", buckets: [] },
  { kind: "snapshots", label: "Report snapshots", buckets: [] },
  { kind: "tcms-requirements", label: "Requirements by TCMS execution evidence", buckets: [{ value: "", label: "All outcomes" }, ...OUTCOMES.map((o) => ({ value: o, label: OUTCOME_LABEL[o] }))] },
];

function Drilldown({ filters, nonce }: { filters: CoverageFilters; nonce: number }) {
  const [kind, setKind] = useState("requirements");
  const [bucket, setBucket] = useState("");
  const def = DRILLS.find((d) => d.kind === kind) ?? DRILLS[0];
  return (
    <div className="space-y-3">
      <form className="flex flex-wrap items-end gap-3" aria-label="Drilldown" onSubmit={(e) => e.preventDefault()}>
        <label className="text-xs font-medium text-slate-600">Show<select className={`${field} mt-1 block`} value={kind} onChange={(e) => { setKind(e.target.value); setBucket(""); }}>{DRILLS.map((d) => <option key={d.kind} value={d.kind}>{d.label}</option>)}</select></label>
        {def.buckets.length ? <label className="text-xs font-medium text-slate-600">Filter<select className={`${field} mt-1 block`} value={bucket} onChange={(e) => setBucket(e.target.value)}>{def.buckets.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</select></label> : null}
      </form>
      <DrillTable key={`${kind}|${bucket}`} kind={kind} bucket={bucket} filters={filters} nonce={nonce} title={def.label} id="drilldown-table" note="Evidence rows for the current filters. Totals match the figures above." />
    </div>
  );
}

// ---------- panels ----------

const WARN_CLASS = { warning: "border-amber-300 bg-amber-50 text-amber-900", info: "border-slate-300 bg-slate-50 text-slate-800" } as const;
export function Warnings({ warnings }: { warnings: CoverageSummary["warnings"] }) {
  if (warnings.length === 0) return null;
  return (
    <ul className="space-y-2" aria-label="Missing-data warnings">
      {warnings.map((w) => <li key={w.code} role="status" data-warning={w.code} className={`rounded-lg border p-3 text-sm ${WARN_CLASS[w.severity]}`}>{w.message}</li>)}
    </ul>
  );
}

export function SnapshotPanel({ s }: { s: CoverageSummary }) {
  const c = s.snapshotCoverage, r = s.regression;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className={`${card} p-4`} data-testid="snapshot-coverage">
        <h3 className="text-sm font-semibold text-slate-900">Test execution status (report snapshot)</h3>
        {c.state === "restricted" ? <p className="mt-2 text-sm text-slate-600">{c.reason}</p> : c.state === "unknown" ? <p className="mt-2 text-sm text-slate-600"><span className="rounded border border-dashed border-slate-400 px-1.5">Unknown</span> {c.reason}</p> : (
          <>
            <p className="mt-2 text-sm text-slate-700">Executed {c.ran} of {c.planned} planned tests ({<Pct m={c.rate} />}) in the snapshot of {c.takenAt}. <QBadge evidence={c.evidence} /></p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-600">Passed</dt><dd>{fmtCount(c.passed)}</dd><dt className="text-slate-600">Failed</dt><dd>{fmtCount(c.failed)}</dd>
              <dt className="text-slate-600">Blocked</dt><dd>{fmtCount(c.blocked)}</dd><dt className="text-slate-600">Skipped</dt><dd>{fmtCount(c.skipped)}</dd><dt className="text-slate-600">Not run</dt><dd>{fmtCount(c.notRun)}</dd>
            </dl>
            {c.breakdown === "unknown" ? <p className="mt-2 text-xs text-slate-600">The report gave no passed/failed split, so the breakdown is Unknown. Blocked, skipped and not-run tests are not counted as executed.</p> : <p className="mt-2 text-xs text-slate-600">Executed means passed plus failed. Blocked, skipped and not-run tests are not executed and stay in the planned total.</p>}
          </>
        )}
      </div>
      <div className={`${card} p-4`} data-testid="regression">
        <h3 className="text-sm font-semibold text-slate-900">Regression pass rate</h3>
        {r.state === "restricted" ? <p className="mt-2 text-sm text-slate-600">{r.reason}</p> : r.state === "unavailable" ? (
          <div className="mt-2 rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700"><p className="font-medium">Unavailable</p><p className="mt-1">{r.reason}</p><p className="mt-1 text-xs text-slate-600">What would enable it: {r.enabledBy}</p></div>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-700"><Pct m={r.rate} /> of executed regression tests passed in the snapshot of {r.takenAt}. <QBadge evidence={r.evidence} /></p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm"><dt className="text-slate-600">Passed</dt><dd>{fmtCount(r.passed)}</dd><dt className="text-slate-600">Failed</dt><dd>{fmtCount(r.failed)}</dd><dt className="text-slate-600">Blocked (not in the rate)</dt><dd>{fmtCount(r.blocked)}</dd><dt className="text-slate-600">Skipped (not in the rate)</dt><dd>{fmtCount(r.skipped)}</dd></dl>
          </>
        )}
      </div>
    </div>
  );
}

export function AutomationPanel({ a }: { a: CoverageSummary["automation"] }) {
  const d = DEFINITIONS.automation_coverage;
  return (
    <div role="status" data-testid="automation" className="rounded-xl border border-dashed border-slate-400 bg-white p-4 text-sm text-slate-700">
      <p className="font-medium text-slate-900">Unavailable</p>
      <p className="mt-1">{a.reason}</p>
      <p className="mt-2"><span className="font-medium">What it would measure: </span>{d.formula}</p>
      <p className="mt-1"><span className="font-medium">What would enable it: </span>{a.enabledBy}</p>
    </div>
  );
}

function Row({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return  <div className="grid gap-1 border-t border-slate-100 py-2 first:border-t-0 sm:grid-cols-[14rem_1fr]"><dt className="text-sm font-medium text-slate-800">{label}</dt><dd className="text-sm text-slate-700">{children}{note ? <span className="mt-0.5 block text-xs text-slate-500">{note}</span> : null}</dd></div>;
}

export function Effectiveness({ e }: { e: CoverageSummary["effectiveness"] }) {
  return (
    <dl data-testid="effectiveness">
      <Row label="Defects found during testing" note="Distinct defects linked from a test execution; each indicator is shown on its own, there is no combined score."><MeasuredValue m={e.defectsFound} fmt={String} /></Row>
      <Row label="Found in testing"><MeasuredValue m={e.distribution.foundInTesting} fmt={String} /></Row>
      <Row label="Found at other stages"><MeasuredValue m={e.distribution.other} fmt={String} /></Row>
      <Row label="Repeat failure candidates" note="Subjects whose defects were found by two or more executions. A candidate for review, not a conclusion."><MeasuredValue m={e.repeatFailures} fmt={String} /> {e.repeatFailures.status === "ok" ? <QBadge evidence="inferred" /> : null}</Row>
      <Row label="Regression failures over time">
        {e.regressionTrend.state === "ok" ? <ul className="flex flex-wrap gap-x-4">{e.regressionTrend.points.map((p) => <li key={p.takenAt}>{fmtDay(p.takenAt)}: {p.failed} failed</li>)}</ul> : <span className="rounded border border-dashed border-slate-400 px-1.5">{e.regressionTrend.state === "restricted" ? "Restricted" : "Unavailable"}</span>}
        {e.regressionTrend.state !== "ok" && e.regressionTrend.reason ? <span className="ml-2 text-xs text-slate-600">{e.regressionTrend.reason}</span> : null}
      </Row>
      <Row label="Production escapes" note="Owned by the Defect module. Only people-confirmed classifications are counted."><MeasuredValue m={e.productionEscapes} fmt={String} /></Row>
    </dl>
  );
}

const TREND_METRICS = ["requirement_design_coverage", "requirement_execution_coverage", "test_execution_coverage"];
export function TrendPanel({ trend, snapshot, filters, onSaved }: { trend: CoverageSummary["trend"]; snapshot: boolean; filters: CoverageFilters; onSaved: () => void }) {
  const [state, setState] = useState<{ busy: boolean; message: string | null; error: boolean }>({ busy: false, message: null, error: false });
  const dims = [filters.release, filters.squad, filters.project].filter(Boolean);
  const canSave = snapshot && !!(filters.release || filters.squad || filters.project);
  async function save() {
    setState({ busy: true, message: null, error: false });
    const body: Record<string, string> = {};
    for (const k of ["project", "squad", "release"] as const) if (filters[k]) body[k] = filters[k];
    if (filters.from && filters.to) Object.assign(body, { from: filters.from, to: filters.to, basis: filters.basis });
    try {
      const res = await fetch("/api/performance/quality/coverage/snapshots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as { message?: string; saved?: { created: boolean }[] };
      if (!res.ok) setState({ busy: false, message: j.message ?? "Could not save the snapshot.", error: true });
      else { setState({ busy: false, message: j.saved?.some((s) => s.created) ? "Snapshot saved." : "These inputs were already saved; nothing was added.", error: false }); onSaved(); }
    } catch { setState({ busy: false, message: "Network error. Please try again.", error: true }); }
  }
  const days = [...new Set(trend.points.map((p) => p.takenAt.slice(0, 10)))].sort();
  const series = TREND_METRICS.map((m, i) => ({ name: METRIC_LABEL[m], dash: i > 0, values: days.map((d): number | null => trend.points.filter((p: TrendPoint) => p.metric === m && p.takenAt.startsWith(d)).map((p) => p.value).pop() ?? null) })).filter((s) => s.values.some((v) => v !== null));
  return (
    <Section title="Coverage trend" id="trend" note="Values as saved at the time. A saved snapshot never changes when Jira changes later.">
      {trend.state === "restricted" ? <p className="text-sm text-slate-600">Saved snapshots are shown to viewers with unrestricted visibility only.</p> : (
        <>
          {dims.length === 0 ? <p className="text-sm text-slate-600">Choose a project, squad or release to see its saved snapshots.</p> : series.length === 0 ? <p className="text-sm text-slate-600">No snapshot has been saved for this selection yet.</p> : <TrendLines title="Saved coverage over time" labels={days} series={series} format={fmtPct} />}
          {snapshot ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button type="button" className={btn} disabled={!canSave || state.busy} onClick={save}>{state.busy ? "Saving..." : "Save a snapshot of the current figures"}</button>
              {!canSave ? <span className="text-xs text-slate-600">Choose a project, squad or release first.</span> : null}
              {state.message ? <span role={state.error ? "alert" : "status"} className={`text-sm ${state.error ? "text-rose-700" : "text-slate-700"}`}>{state.message}</span> : null}
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

export function DefinitionsPanel() {
  const keys = ["eligible", "design_coverage", "execution_coverage", "buckets", "test_execution_coverage", "regression_pass_rate", "automation_coverage", "change_coverage", "defects_found", "repeat_failures", "regression_trend", "production_escapes", "coverage_trend", "grouping", ...TCMS_DEFINITION_KEYS];
  return (
    <Section title="How these numbers are made" id="explanations" note="Every figure on this page is defined here, including what it leaves out.">
      <div className="space-y-2">
        {keys.map((k) => { const d = DEFINITIONS[k] ?? TCMS_DEFINITIONS[k]; return (
          <details key={k} className="rounded-lg border border-slate-200 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-800">{d.label}</summary>
            <dl className="mt-2 space-y-1 text-slate-700">
              {([["Formula", d.formula], ["Numerator", d.numerator], ["Denominator", d.denominator], ["Eligibility", d.eligibility], ["Exclusions", d.exclusions], ["Evidence", d.evidence], ["Limitation", d.limitation]] as const).map(([l, v]) => <div key={l}><dt className="inline font-medium">{l}: </dt><dd className="inline">{v}</dd></div>)}
            </dl>
          </details>
        ); })}
      </div>
    </Section>
  );
}

// ---------- screen ----------

function FilterBar({ value, onChange, options, error }: { value: CoverageFilters; onChange: (f: CoverageFilters) => void; options: Options | null; error: string | null }) {
  const set = (p: Partial<CoverageFilters>) => onChange({ ...value, ...p });
  const releases = (options?.releases ?? []).filter((r) => !value.project || r.projectKey === value.project);
  return (
    <form className="flex flex-wrap items-end gap-3" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
      <label className="text-xs font-medium text-slate-600">Project<select className={`${field} mt-1 block`} value={value.project} onChange={(e) => set({ project: e.target.value, release: "" })}><option value="">All projects</option>{(options?.projects ?? []).map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
      <label className="text-xs font-medium text-slate-600">Squad (assignee)<select className={`${field} mt-1 block max-w-[14rem]`} value={value.squad} onChange={(e) => set({ squad: e.target.value })}><option value="">All squads</option>{(options?.squads ?? []).map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      <label className="text-xs font-medium text-slate-600">Release (current fix version)<select className={`${field} mt-1 block max-w-[14rem]`} value={value.release} onChange={(e) => set({ release: e.target.value })}><option value="">All releases</option>{releases.map((r) => <option key={r.versionId} value={r.versionId}>{r.projectKey} {r.name}</option>)}</select></label>
      <label className="text-xs font-medium text-slate-600">From<input type="date" className={`${field} mt-1 block`} value={value.from} onChange={(e) => set({ from: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">To<input type="date" className={`${field} mt-1 block`} value={value.to} onChange={(e) => set({ to: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">Period by<select className={`${field} mt-1 block`} value={value.basis} onChange={(e) => set({ basis: e.target.value as "created" | "resolved" })}><option value="created">Created date</option><option value="resolved">Resolved date</option></select></label>
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
    </form>
  );
}

export default function CoverageView({ initial }: { initial?: CoverageFilters } = {}) {
  const [filters, setFilters] = useState<CoverageFilters>(() => initial ?? emptyFilters());
  const [nonce, setNonce] = useState(0);
  const error = validPeriod(filters);
  const url = error ? null : `/api/performance/quality/coverage?${queryOf(filters)}`;
  const r = useRemote<Summary>(url, nonce);
  const [lastOptions, setLastOptions] = useState<Options | null>(null);
  if (r.status === "ok" && r.data.options !== lastOptions) setLastOptions(r.data.options);
  return (
    <div className="mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Test Coverage and Effectiveness</h1>
        <p className="mt-1 text-sm text-slate-600">Which requirements have test evidence, and what testing found. Design coverage (a test exists) and execution coverage (a test ran) are separate questions. Nothing here says the tests passed unless a report states it, and nothing ranks people.</p>
      </header>
      <FilterBar value={filters} onChange={setFilters} options={lastOptions} error={error} />
      {error ? null : r.status === "loading" ? <Skeleton label="Loading test coverage" /> : r.status === "error" ? (
        r.code === 404 ? <Unavailable title="Test coverage is not available">This feature is switched off or the selection no longer exists. An administrator can turn quality metrics on in Settings.</Unavailable> : <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
      ) : <Body d={r.data} filters={filters} nonce={nonce} onSaved={() => setNonce((n) => n + 1)} />}
      <DefinitionsPanel />
    </div>
  );
}

export function Body({ d, filters, nonce, onSaved }: { d: Summary; filters: CoverageFilters; nonce: number; onSaved: () => void }) {
  const s = d.summary, q = s.requirements;
  const intro = useMemo(() => <Warnings warnings={s.warnings} />, [s.warnings]);
  if (q.state === "unavailable") return (
    <div className="space-y-4">
      {intro}
      <Unavailable title="Requirement coverage is unavailable">{q.reason} An administrator maps issue types on the Quality sources page. Nothing here means zero.</Unavailable>
      <Section title="Automation evidence" id="automation"><AutomationPanel a={s.automation} /></Section>
    </div>
  );
  return (
    <div className="space-y-4">
      {intro}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Tile label="Eligible requirements" value={q.eligible} sub={`${q.excluded.cancelled} cancelled and ${q.excluded.deleted} deleted left out`} evidence="observed" />
        <Tile label="Design coverage" value={<Pct m={q.design.value} />} sub={q.design.numerator !== null ? `${q.design.numerator} of ${q.design.denominator} have a test case` : "has a linked test case"} />
        <Tile label="Execution coverage" value={<Pct m={q.execution.value} />} sub={q.execution.numerator !== null ? `${q.execution.numerator} of ${q.execution.denominator} have an executed test execution` : "has an executed test execution"} />
        <Tile label="Report execution coverage" value={<Pct m={s.snapshotCoverage.rate} />} sub={s.snapshotCoverage.state === "ok" ? `${s.snapshotCoverage.ran} of ${s.snapshotCoverage.planned} planned tests ran to a result` : "executed / planned, from a report"} />
        <Tile label="Regression pass rate" value={s.regression.state === "ok" ? <Pct m={s.regression.rate} /> : s.regression.state === "restricted" ? "Restricted" : "Unavailable"} sub="passed / (passed + failed)" />
        <Tile label="Change coverage" value={s.change.state === "ok" ? <Pct m={s.change.rate} /> : "Unavailable"} sub={s.change.state === "ok" ? `${s.change.covered} of ${s.change.delivered} delivered changes executed` : s.change.reason ?? undefined} />
      </div>
      <p className="text-xs text-slate-600">Evidence: design and execution coverage {q.design.value.status === "ok" ? <QBadge evidence={q.design.evidence} /> : <QBadge evidence="unavailable" />}; change coverage <QBadge evidence={s.change.evidence} />. Hover a badge for its meaning.</p>
      <Section title="Requirement coverage" id="requirement-coverage" note="The three buckets add up to the eligible requirements.">
        {q.eligible === 0 ? <p className="text-sm text-slate-600">There are no eligible requirements for this selection. Change the project, squad, release or period.</p> : q.buckets ? <><BucketChart buckets={q.buckets} eligible={q.eligible} />{q.stateUnknownOnly ? <p className="mt-2 text-xs text-slate-600">{q.stateUnknownOnly} of the requirements not shown as executed have only executions whose state is Unknown: a Done status in Jira does not show that testing ran, so they are not counted as executed. The Phase 3 history backfill can establish more.</p> : null}</> : <p className="text-sm text-slate-600">The evidence buckets are Unknown because test evidence has not been materialised for this scope; requirements are not shown as untested.</p>}
      </Section>
      <Section title="Execution status and regression" id="execution-status" note="From the Test Completion Report snapshot of the selected release. Counts were typed by a person; no test tool supplied them."><SnapshotPanel s={s} /></Section>
      <TcmsSection key={queryOf(filters)} filters={filters} nonce={nonce} />
      <Section title="Automation evidence" id="automation"><AutomationPanel a={s.automation} /></Section>
      <Section title="Effectiveness indicators" id="effectiveness" note="Separate indicators, never combined into one score."><Effectiveness e={s.effectiveness} /></Section>
      <Section title="Coverage by squad" id="by-squad" note="Squad is the requirement's assignee squad. Listed alphabetically; not a ranking."><GroupTable title="Coverage by squad" rows={s.bySquad} firstColumn="Squad" /></Section>
      <Section title="Coverage by release" id="by-release" note="Current fix version. A requirement in two releases is counted in both, so rows overlap."><GroupTable title="Coverage by release" rows={s.byRelease} firstColumn="Release" /></Section>
      {d.capabilities.evidence ? (
        <>
          <DrillTable kind="untested" bucket="" filters={filters} nonce={nonce} title="Untested scope" id="untested-table" note="Eligible requirements with no test evidence at all, in key order." />
          <Section title="Drilldown" id="drilldown"><Drilldown filters={filters} nonce={nonce} /></Section>
        </>
      ) : <p className="text-sm text-slate-600">Requirement lists and evidence rows need the evidence permission.</p>}
      <TrendPanel trend={s.trend} snapshot={d.capabilities.snapshot} filters={filters} onSaved={onSaved} />
    </div>
  );
}
