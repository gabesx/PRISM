import type { CiRow } from "@/lib/delivery/cicd/drilldown";
import type { FlakyCandidate, RepeatedFailure, RepoCiRow, WorkflowRow, JobRow } from "@/lib/delivery/cicd/engine";
import { COVERAGE_LABEL, fmtDateTime, fmtMinutes, fmtPct } from "../prs/shared";
import { EvidenceBadge, MeasuredValue, td, th } from "../prs/ui";

const wrap = "relative overflow-x-auto";
const rate = (m: RepoCiRow["successRate"]) => (m.status === "ok" ? ({ status: "ok", value: m.value.rate } as const) : m);

export function RepoCiTable({ rows }: { rows: RepoCiRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No repositories in view.</p>;
  return (
    <div className={wrap}><table className="min-w-full text-left">
      <caption className="sr-only">Pipeline health by repository, alphabetical</caption>
      <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Data</th><th scope="col" className={th}>Attempts</th><th scope="col" className={th}>Failed</th><th scope="col" className={th}>Success rate</th><th scope="col" className={th}>Duration (median)</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.repositoryId} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-medium`}>{r.repository}</th>
          <td className={td}><span className="mr-1">{COVERAGE_LABEL[r.coverage] ?? r.coverage}</span><EvidenceBadge evidence={r.evidence} /></td>
          <td className={td}>{r.attempts}</td><td className={td}>{r.failed}</td>
          <td className={td}><MeasuredValue m={rate(r.successRate)} fmt={fmtPct} /></td>
          <td className={td}><MeasuredValue m={r.durationP50} fmt={fmtMinutes} /></td>
        </tr>))}</tbody>
    </table></div>
  );
}

export function BottleneckTables({ workflows, jobs, queue }: { workflows: WorkflowRow[]; jobs: JobRow[]; queue: WorkflowRow[] }) {
  const empty = <p className="text-sm text-slate-500">Not enough measured runs to rank.</p>;
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium text-slate-800">Slowest workflows (90th percentile duration)</h3>
        {workflows.length === 0 ? empty : <div className={wrap}><table className="mt-1 min-w-full text-left"><caption className="sr-only">Slowest workflows</caption><thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>p90 duration</th><th scope="col" className={th}>Attempts</th></tr></thead>
          <tbody>{workflows.map((w) => <tr key={`${w.repositoryId}|${w.workflow}`} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{w.repository}</th><td className={td}>{w.workflow}</td><td className={td}><MeasuredValue m={w.durationP90} fmt={fmtMinutes} /></td><td className={td}>{w.attempts}</td></tr>)}</tbody></table></div>}
      </div>
      <div>
        <h3 className="text-sm font-medium text-slate-800">Slowest jobs (90th percentile duration)</h3>
        {jobs.length === 0 ? <p className="text-sm text-slate-500">No job data, or not enough measured jobs.</p> : <div className={wrap}><table className="mt-1 min-w-full text-left"><caption className="sr-only">Slowest jobs</caption><thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>Job</th><th scope="col" className={th}>p90 duration</th><th scope="col" className={th}>Samples</th></tr></thead>
          <tbody>{jobs.map((j) => <tr key={`${j.repositoryId}|${j.workflow}|${j.job}`} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{j.repository}</th><td className={td}>{j.workflow}</td><td className={td}>{j.job}</td><td className={td}><MeasuredValue m={j.durationP90} fmt={fmtMinutes} /></td><td className={td}>{j.samples}</td></tr>)}</tbody></table></div>}
      </div>
      <div>
        <h3 className="text-sm font-medium text-slate-800">Longest queues (90th percentile)</h3>
        {queue.length === 0 ? empty : <div className={wrap}><table className="mt-1 min-w-full text-left"><caption className="sr-only">Longest queue times by workflow</caption><thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>p90 queue</th><th scope="col" className={th}>Longest</th></tr></thead>
          <tbody>{queue.map((w) => <tr key={`${w.repositoryId}|${w.workflow}`} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{w.repository}</th><td className={td}>{w.workflow}</td><td className={td}><MeasuredValue m={w.queueP90} fmt={fmtMinutes} /></td><td className={td}>{fmtMinutes(w.queueMax)}</td></tr>)}</tbody></table></div>}
      </div>
    </div>
  );
}

export function FlakyTable({ rows, minCommits, singleOccurrences }: { rows: FlakyCandidate[]; minCommits: number; singleOccurrences: number }) {
  return (
    <div>
      {rows.length === 0 ? <p className="text-sm text-slate-600">No flaky candidates: no pipeline has contradictory outcomes (a failure and a later success on the same commit) on at least {minCommits} commits in this period.</p> : (
        <div className={wrap}><table className="min-w-full text-left"><caption className="sr-only">Flaky pipeline candidates</caption>
          <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>Job</th><th scope="col" className={th}>Label</th><th scope="col" className={th}>Evidence</th><th scope="col" className={th}>Last seen (UTC)</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={`${c.repositoryId}|${c.workflow}|${c.job ?? ""}`} className="border-t border-slate-100 align-top">
              <th scope="row" className={`${td} font-normal`}>{c.repository}</th><td className={td}>{c.workflow}</td><td className={td}>{c.job ?? "(whole workflow)"}</td>
              <td className={td}><span className="rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-900">{c.label}</span></td>
              <td className={td}>{c.commitsAffected} commits had a failure and then a success on the same commit ({c.failedAttempts} failed, {c.laterSuccesses} later passing attempts)</td>
              <td className={td}>{fmtDateTime(c.lastSeenAt)}</td>
            </tr>))}</tbody></table></div>
      )}
      <p className="mt-2 text-xs text-slate-600">A candidate is a pipeline whose outcome changed with no code change. It is not a verdict and says nothing about individual tests, which are not recorded.{singleOccurrences > 0 ? ` ${singleOccurrences} more pipeline${singleOccurrences === 1 ? " has" : "s have"} one such commit only, which is not enough to list.` : ""}</p>
    </div>
  );
}

export function RepeatedTable({ rows, n }: { rows: RepeatedFailure[]; n: number }) {
  if (rows.length === 0) return <p className="text-sm text-slate-600">No pipeline failed in {n} or more distinct runs in this period.</p>;
  return (
    <div className={wrap}><table className="min-w-full text-left"><caption className="sr-only">Repeated failures</caption>
      <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>Job</th><th scope="col" className={th}>Failed runs</th><th scope="col" className={th}>Failed attempts</th><th scope="col" className={th}>Last failure (UTC)</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={`${r.level}|${r.repositoryId}|${r.workflow}|${r.job ?? ""}`} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{r.repository}</th><td className={td}>{r.workflow}</td><td className={td}>{r.job ?? "(whole workflow)"}</td><td className={td}>{r.distinctRuns}</td><td className={td}>{r.failedAttempts}</td><td className={td}>{fmtDateTime(r.lastFailureAt)}</td></tr>)}</tbody></table></div>
  );
}

export function CiEvidenceTable({ rows, caption }: { rows: CiRow[]; caption: string }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No pipeline runs match.</p>;
  return (
    <div className={wrap}><table className="min-w-full text-left"><caption className="sr-only">{caption}</caption>
      <thead><tr><th scope="col" className={th}>Repository</th><th scope="col" className={th}>Workflow</th><th scope="col" className={th}>Run / attempt</th><th scope="col" className={th}>Outcome</th><th scope="col" className={th}>Created (UTC)</th><th scope="col" className={th}>Queue</th><th scope="col" className={th}>Duration</th><th scope="col" className={th}>Commit</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={`${r.repositoryId}|${r.runId}|${r.attempt}`} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-normal`}>{r.repository}</th><td className={td}>{r.workflow}</td><td className={td}>{r.runId} / {r.attempt}</td>
          <td className={td}>{r.conclusion ?? r.status}</td><td className={td}>{fmtDateTime(r.createdAt)}</td><td className={td}>{fmtMinutes(r.queueMinutes)}</td><td className={td}>{fmtMinutes(r.durationMinutes)}</td><td className={td}>{r.headSha ? r.headSha.slice(0, 10) : "-"}</td>
        </tr>))}</tbody></table></div>
  );
}
