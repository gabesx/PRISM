"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { ChangeRow, DeploymentRow, FailureRow, CandidateRow } from "@/lib/delivery/dora/engine";
import { api, BTN, CARD, EVIDENCE_LABEL, fmtDateTime, fmtHours, type DrillKind, type DrillPage, type Json } from "./shared";

export const DRILL_TABS: { kind: DrillKind; label: string; blurb: string }[] = [
  { kind: "deployments", label: "Deployments", blurb: "Every deployment in the period with its status history, how it was classified and the commits it carried." },
  { kind: "changes", label: "Changes", blurb: "Each change with its start and end instants and evidence, including those excluded from lead time and why." },
  { kind: "failures", label: "Failures", blurb: "Production deployments counted as failures, with their qualifying incident links and recovery." },
  { kind: "candidates", label: "Incident candidates", blurb: "Incidents that overlap a deployment in time only. They are shown for review and are never counted." },
];
const COUNTED: Record<string, string> = {
  frequency: "Counted in frequency", failed: "Failed (not in frequency)", incomplete: "Incomplete: no terminal status", excluded_non_production: "Excluded: non-production",
  excluded_unknown_environment: "Excluded: environment not classified", excluded_no_coverage: "Excluded: no deployment coverage",
};
const CHANGE_STATUS: Record<string, string> = { included: "In lead time", reverted: "Excluded: revert", not_deployed: "Excluded: not yet deployed or association missing", no_start: "Excluded: no commit time", invalid_order: "Excluded: deployment before commit", deployed_later: "Outside the period" };
const CAUSE: Record<string, string> = { failed_deployment: "Failed deployment", incident_linked: "Incident-linked", both: "Failed deployment and incident-linked" };
const RECOVERY: Record<string, string> = { completed: "Recovered", unresolved: "Unresolved (censored)", no_evidence: "No recovery evidence" };

const th = "py-2 pr-3 text-xs font-semibold uppercase tracking-wide text-slate-500";
const td = "py-2 pr-3 align-top";

function Table({ caption, head, children, wide = "min-w-[44rem]" }: { caption: string; head: string[]; children: ReactNode; wide?: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table className={`w-full ${wide} text-left text-sm`}>
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{head.map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function DeploymentTable({ rows }: { rows: Json<DeploymentRow>[] }) {
  return (
    <Table caption="Deployments in the period" head={["Deployment", "Environment", "Outcome", "Status history", "Commits"]}>
      {rows.map((r) => (
        <tr key={r.id} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-medium text-slate-900`}>{r.repository}{r.service ? ` / ${r.service}` : ""}<div className="font-normal text-xs text-slate-500">{r.externalId} · {r.sha.slice(0, 7)}{r.rollbackOfExternalId ? ` · rollback of ${r.rollbackOfExternalId}` : ""}</div></th>
          <td className={td}>{r.environment}<div className="text-xs text-slate-500">{r.envClass === "production" ? "production" : r.envClass === "non_production" ? "non-production" : "not classified"}</div></td>
          <td className={td}>{COUNTED[r.counted]}</td>
          <td className={`${td} text-xs`}><ol>{r.statuses.map((s, i) => <li key={i}>{s.state}: {fmtDateTime(s.at)}</li>)}</ol></td>
          <td className={`${td} break-all text-xs`}>{r.commitCount === 0 ? "none recorded" : `${r.commitCount}: ${r.commitShas.slice(0, 5).map((s) => s.slice(0, 7)).join(", ")}${r.commitCount > 5 ? ", …" : ""}`}</td>
        </tr>
      ))}
    </Table>
  );
}
export function ChangeTable({ rows }: { rows: Json<ChangeRow>[] }) {
  return (
    <Table caption="Changes and their lead time" head={["Change", "Status", "Started", "Production success", "Lead time", "Evidence"]}>
      {rows.map((r) => (
        <tr key={r.key} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-medium text-slate-900`}>{r.repository} {r.ref}<div className="max-w-xs truncate text-xs font-normal text-slate-500">{r.title ?? ""}{r.author ? ` · ${r.author}` : ""}</div></th>
          <td className={td}>{CHANGE_STATUS[r.status]}{r.note && <div className="text-xs text-slate-500">{r.note}</div>}</td>
          <td className={`${td} text-xs`}>{fmtDateTime(r.startAt)}{r.startEvidence && <div>{EVIDENCE_LABEL[r.startEvidence]}</div>}</td>
          <td className={`${td} text-xs`}>{fmtDateTime(r.endAt)}{r.endEvidence && <div>{EVIDENCE_LABEL[r.endEvidence]}</div>}</td>
          <td className={`${td} tabular-nums`}>{r.hours === null ? "Unknown" : fmtHours(r.hours)}</td>
          <td className={td}>{EVIDENCE_LABEL[r.evidence]}</td>
        </tr>
      ))}
    </Table>
  );
}
export function FailureTable({ rows }: { rows: Json<FailureRow>[] }) {
  return (
    <Table caption="Failures counted in the change failure rate" head={["Deployment", "Cause", "When", "Incident links", "Recovery"]}>
      {rows.map((r) => (
        <tr key={r.deploymentId} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-medium text-slate-900`}>{r.repository}{r.service ? ` / ${r.service}` : ""}<div className="text-xs font-normal text-slate-500">deployment {r.deploymentId}</div></th>
          <td className={td}>{CAUSE[r.cause]}{r.failureState && <div className="text-xs text-slate-500">status: {r.failureState}</div>}</td>
          <td className={`${td} text-xs`}>{fmtDateTime(r.terminalAt)}</td>
          <td className={`${td} text-xs`}>{r.incidents.length === 0 ? "none" : <ul>{r.incidents.map((i) => <li key={i.incidentId}>{i.title ?? `Incident ${i.incidentId}`} ({i.evidence.replace("_", " ")}, {i.status}){i.recoveryHours !== null ? `: ${fmtHours(i.recoveryHours)}` : ""}</li>)}</ul>}</td>
          <td className={td}>{RECOVERY[r.recovery]}</td>
        </tr>
      ))}
    </Table>
  );
}
export function CandidateTable({ rows }: { rows: Json<CandidateRow>[] }) {
  return (
    <Table caption="Incident candidates that are not counted" head={["Deployment", "Incident", "Evidence", "Counted"]} wide="min-w-[30rem]">
      {rows.map((r) => (
        <tr key={`${r.deploymentId}-${r.incidentId}`} className="border-t border-slate-100">
          <th scope="row" className={`${td} font-medium text-slate-900`}>{r.repository}{r.service ? ` / ${r.service}` : ""}<div className="text-xs font-normal text-slate-500">deployment {r.deploymentId}</div></th>
          <td className={td}>{r.incidentTitle ?? `Incident ${r.incidentId}`}</td>
          <td className={td}>{r.evidence.replace(/_/g, " ")}</td>
          <td className={td}>No (not an explicit link)</td>
        </tr>
      ))}
    </Table>
  );
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: DrillPage };

/** Paginated evidence. The page and kind are part of the request key so a stale answer is never shown for another request. */
export default function Drilldown({ query }: { query: string }) {
  const [kind, setKind] = useState<DrillKind>("deployments");
  const [page, setPage] = useState(1);
  const [done, setDone] = useState<{ key: string; state: State } | null>(null);
  const key = `${query}|${kind}|${page}`;
  const url = `/api/performance/delivery/dora/drilldown?${query}&kind=${kind}&page=${page}&pageSize=25`;
  useEffect(() => {
    let cancelled = false;
    api<DrillPage>(url).then((r) => { if (!cancelled) setDone({ key, state: r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message } }); });
    return () => { cancelled = true; };
  }, [url, key]);
  const state: State = done?.key === key ? done.state : { status: "loading" };
  const tab = DRILL_TABS.find((t) => t.kind === kind) as (typeof DRILL_TABS)[number];
  const data = state.status === "ok" ? state.data : null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="drill-h">
      <h2 id="drill-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Source evidence</h2>
      <div role="tablist" aria-label="Evidence type" className="flex flex-wrap gap-2">
        {DRILL_TABS.map((t) => (
          <button key={t.kind} role="tab" type="button" aria-selected={t.kind === kind} onClick={() => { setKind(t.kind); setPage(1); }}
            className={`rounded-lg border px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${t.kind === kind ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>{t.label}</button>
        ))}
      </div>
      <p className="text-sm text-slate-600">{tab.blurb}</p>
      <div role="tabpanel" aria-live="polite" aria-busy={state.status === "loading"}>
        {state.status === "loading" && <div className="h-24 animate-pulse rounded-lg bg-slate-100"><span className="sr-only">Loading evidence…</span></div>}
        {state.status === "error" && <p role="alert" className="text-sm text-red-700">{state.message}</p>}
        {data && data.rows.length === 0 && <p className="text-sm text-slate-600">No rows for this period and filters.</p>}
        {data && data.rows.length > 0 && (
          <>
            {data.truncated && <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">The row limit was reached; older records are missing from this list.</p>}
            {kind === "deployments" && <DeploymentTable rows={data.rows as unknown as Json<DeploymentRow>[]} />}
            {kind === "changes" && <ChangeTable rows={data.rows as unknown as Json<ChangeRow>[]} />}
            {kind === "failures" && <FailureTable rows={data.rows as unknown as Json<FailureRow>[]} />}
            {kind === "candidates" && <CandidateTable rows={data.rows as unknown as Json<CandidateRow>[]} />}
          </>
        )}
      </div>
      {data && data.total > 0 && (
        <nav aria-label="Pagination" className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <button type="button" className={BTN} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages} ({data.total} rows)</span>
          <button type="button" className={BTN} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </nav>
      )}
    </section>
  );
}
