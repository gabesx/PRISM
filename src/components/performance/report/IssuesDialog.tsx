"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import ModalShell from "@/components/performance/report/ModalShell";
import { JiraKey } from "@/components/performance/report/JiraKey";
import { formatYmd } from "@/lib/performance/formatDates";
import type { IssueItem, IssueMetric } from "@/lib/performance/testReportDefects";

export const METRIC_LABEL: Record<IssueMetric, string> = { bugs: "Bugs", defects: "Defects", total: "All issues", closed: "Closed", open: "Still open" };

export type IssueQuery = { title: string; metric: IssueMetric; epic?: string; severity?: string };

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; issues: IssueItem[]; total: number; capped: boolean; asOf: string };

/**
 * The issues behind a number in the defect tables. Opens over the page, loads the list for exactly that number from the server,
 * and closes with Escape, the close button or a click outside it. Keyboard focus stays inside while it is open.
 */
export default function IssuesDialog({ reportId, query, jiraBaseUrl, onClose }: { reportId: number; query: IssueQuery; jiraBaseUrl: string | null; onClose: () => void }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ id: String(reportId), metric: query.metric });
    if (query.epic !== undefined) params.set("epic", query.epic);
    if (query.severity !== undefined) params.set("severity", query.severity);
    fetch(`/api/qa/test-report-completion/defect-issues?${params}`)
      .then(async (res) => ({ res, json: await res.json() }))
      .then(({ res, json }) => {
        if (cancelled) return;
        setState(res.ok && json.success ? { kind: "ready", issues: json.issues, total: json.total, capped: json.capped, asOf: json.asOf } : { kind: "error", message: json.message ?? "Failed to load." });
      })
      .catch(() => !cancelled && setState({ kind: "error", message: "Network error. Please try again." }));
    return () => {
      cancelled = true;
    };
  }, [reportId, query.metric, query.epic, query.severity]);

  const count = state.kind === "ready" ? state.total : null;

  return (
    <ModalShell labelledBy="issues-dialog-title" onClose={onClose}>
      <>
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <h2 id="issues-dialog-title" className="break-words text-lg font-semibold text-slate-950">
              {query.title}
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {METRIC_LABEL[query.metric]}
              {count !== null && <> · {count} {count === 1 ? "issue" : "issues"}</>}
              {state.kind === "ready" && <> · as of {formatYmd(state.asOf)}</>}
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
          {query.metric === "open" && state.kind === "ready" && state.issues.length > 0 && (
            <p className="mb-3 text-xs text-slate-500">Open as of {formatYmd(state.asOf)}, the report&rsquo;s end date. Items resolved after that date are still counted here and show their later resolution date.</p>
          )}
          {state.kind === "loading" && <p className="py-8 text-center text-sm text-slate-500">Loading the issues from Jira data…</p>}
          {state.kind === "error" && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{state.message}</p>}
          {state.kind === "ready" && state.issues.length === 0 && <p className="py-8 text-center text-sm italic text-slate-500">No issues.</p>}
          {state.kind === "ready" && state.issues.length > 0 && (
            <>
              <table className="w-full min-w-[720px] border-collapse text-[13px]">
                <thead className="sticky top-0 bg-slate-50">
                  <tr>
                    {["Key", "Summary", "Type", "Severity", "Status", ...(query.epic === undefined ? ["Epic"] : []), "Created", "Resolved"].map((h) => (
                      <th key={h} scope="col" className="border-b border-slate-200 px-3 py-2 text-left font-semibold text-slate-800">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.issues.map((issue) => (
                    <tr key={issue.key} className="align-top">
                      <td className="whitespace-nowrap px-3 py-2 font-medium">
                        <JiraKey base={jiraBaseUrl} issueKey={issue.key} />
                      </td>
                      <td className="max-w-[26rem] break-words px-3 py-2 text-slate-800">{issue.summary || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2">{issue.kind === "bug" ? "Bug" : "Defect"}</td>
                      <td className="whitespace-nowrap px-3 py-2">{issue.severity || "—"}</td>
                      <td className={`whitespace-nowrap px-3 py-2 ${issue.closed ? "text-emerald-700" : "text-red-600"}`}>{issue.status || (issue.closed ? "Closed" : "Open")}</td>
                      {query.epic === undefined && (
                        <td className="max-w-[14rem] break-words px-3 py-2 text-slate-700">
                          {issue.epicKey ? (
                            <>
                              <JiraKey base={jiraBaseUrl} issueKey={issue.epicKey} />
                              {issue.epicLabel ? ` · ${issue.epicLabel}` : ""}
                            </>
                          ) : (
                            "No epic"
                          )}
                        </td>
                      )}
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-700">{formatYmd(issue.created)}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-700">{issue.resolved ? formatYmd(issue.resolved) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {state.capped && <p className="mt-3 text-xs italic text-slate-500">Showing the first {state.issues.length} of {state.total}: still open first, then the newest.</p>}
            </>
          )}
        </div>
      </>
    </ModalShell>
  );
}
