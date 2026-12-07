"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Props = {
  enabled: boolean;
  initialConfig: { jql: string; batchSize: number; maxIssues: number } | null;
};

const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_MAX_ISSUES = 10000;
const BATCH_SIZE_OPTIONS = [100, 250, 500, 1000];

const JQL_EXAMPLES: { label: string; jql: string }[] = [
  {
    label: "Bugs updated in the last hour",
    jql: 'issuetype IN (Bug, Defect, "Defect Sub-task", "Defect Task") AND updated >= -1h',
  },
  {
    label: "Everything resolved in the last 7 days",
    jql: "resolution != Unresolved AND resolutiondate >= -7d",
  },
  {
    label: "Unresolved issues assigned to me",
    jql: "assignee = currentUser() AND resolution = Unresolved",
  },
  {
    label: "One project, newest first",
    jql: 'project = "PROJ" ORDER BY created DESC',
  },
];

type BatchResponse = {
  success: boolean;
  message?: string;
  run_id?: number;
  jql_used?: string;
  batch_index?: number;
  total_processed?: number;
  new_issues?: number;
  updated_issues?: number;
  deleted_issues?: "skipped";
  expected_total?: number | null;
  next_cursor?: string | null;
  done?: boolean;
  errors?: string[];
};

type Progress = { batchIndex: number; totalProcessed: number; expectedTotal: number | null; done: boolean };

async function postAction(body: Record<string, unknown>): Promise<BatchResponse | null> {
  const res = await fetch("/api/performance/custom-jql-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data: BatchResponse | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok && !data?.message) {
    return {
      success: false,
      message: `Request failed (HTTP ${res.status}) — likely a server timeout. Try a smaller batch size or re-run.`,
    };
  }
  return data;
}

function statusPillTone(status: "running" | "completed" | "failed"): string {
  if (status === "running") return "bg-amber-50 text-amber-900 ring-amber-200";
  if (status === "failed") return "bg-rose-50 text-rose-800 ring-rose-200";
  return "bg-emerald-50 text-emerald-800 ring-emerald-200";
}

export default function CustomJqlSyncCard({ enabled, initialConfig }: Props) {
  const router = useRouter();
  const [jql, setJql] = useState(initialConfig?.jql ?? "");
  const [batchSize, setBatchSize] = useState(initialConfig?.batchSize ?? DEFAULT_BATCH_SIZE);
  const [maxIssues, setMaxIssues] = useState(initialConfig?.maxIssues ?? DEFAULT_MAX_ISSUES);
  const [showExamples, setShowExamples] = useState(false);
  const [running, setRunning] = useState<"preview" | "sync" | "saving" | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<BatchResponse | null>(null);

  async function runPreviewOnly() {
    if (!jql.trim()) return;
    setRunning("preview");
    setStatus(null);
    const data = await postAction({ action: "preview", jql });
    if (data?.success) {
      setStatus({
        ok: true,
        msg:
          data.expected_total != null
            ? `~${data.expected_total} issue${data.expected_total === 1 ? "" : "s"} match this JQL.`
            : "Preview succeeded, but Jira didn't return a match count for this query.",
      });
    } else {
      setStatus({ ok: false, msg: data?.message ?? "Preview failed." });
    }
    setRunning(null);
  }

  async function runSyncWithDatabase() {
    if (!jql.trim()) return;
    setRunning("sync");
    setStatus(null);
    setResult(null);

    const preview = await postAction({ action: "preview", jql });
    if (!preview?.success) {
      setStatus({ ok: false, msg: preview?.message ?? "Preview step failed — sync not started." });
      setRunning(null);
      return;
    }
    const expectedTotal = preview.expected_total ?? null;
    setProgress({ batchIndex: -1, totalProcessed: 0, expectedTotal, done: false });

    let cursor: string | null = null;
    let runId: number | null = null;
    let last: BatchResponse | null = null;
    for (;;) {
      const data = await postAction({
        action: "run",
        jql,
        batch_size: batchSize,
        max_issues: maxIssues,
        cursor,
        run_id: runId,
        expected_total: expectedTotal,
      });
      if (!data?.success && !data?.run_id) {
        // Failed before a run row even existed (e.g. already-running 409).
        setStatus({ ok: false, msg: data?.message ?? "Sync failed to start." });
        break;
      }
      last = data;
      runId = data.run_id ?? runId;
      setProgress({
        batchIndex: data.batch_index ?? 0,
        totalProcessed: data.total_processed ?? 0,
        expectedTotal: data.expected_total ?? expectedTotal,
        done: Boolean(data.done),
      });
      if (data.done) break;
      cursor = data.next_cursor ?? null;
    }
    if (last) setResult(last);
    router.refresh();
    setRunning(null);
  }

  async function saveConfiguration() {
    setRunning("saving");
    setStatus(null);
    const data = await postAction({ action: "save_config", jql, batch_size: batchSize, max_issues: maxIssues });
    setStatus({ ok: Boolean(data?.success), msg: data?.message ?? "Save failed." });
    setRunning(null);
  }

  function clearJql() {
    setJql("");
    setBatchSize(DEFAULT_BATCH_SIZE);
    setMaxIssues(DEFAULT_MAX_ISSUES);
    setProgress(null);
    setResult(null);
    setStatus(null);
  }

  const busy = running !== null;
  const pct =
    progress?.expectedTotal != null && progress.expectedTotal > 0
      ? Math.min(100, Math.round((progress.totalProcessed / progress.expectedTotal) * 100))
      : progress?.done
        ? 100
        : 0;
  const progressStatus: "running" | "completed" | "failed" = !progress
    ? "running"
    : progress.done
      ? (result?.success ?? true)
        ? "completed"
        : "failed"
      : "running";

  const finalJson = result
    ? {
        errors: result.errors ?? [],
        success: result.success,
        jql_used: result.jql_used,
        new_issues: result.new_issues,
        deleted_issues: result.deleted_issues,
        expected_total: result.expected_total,
        updated_issues: result.updated_issues,
        total_processed: result.total_processed,
      }
    : null;

  return (
    <section className="bg-white rounded-xl shadow-sm p-6 border border-amber-200">
      <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-2">
        Sync from Jira (custom JQL) <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">admin</span>
      </h2>
      <p className="text-sm text-slate-500 mb-4">
        Choose issues with JQL, preview the match count, then sync into the same database the rest
        of the app reads from — a separate, narrower alternative to the date-range sync above.
      </p>

      {enabled ? (
        <div className="space-y-3">
          <div>
            <label className="text-sm text-slate-600" htmlFor="custom-jql-query">
              JQL Query
            </label>
            <textarea
              id="custom-jql-query"
              value={jql}
              onChange={(e) => setJql(e.target.value)}
              disabled={busy}
              rows={4}
              placeholder='e.g. issuetype IN (Bug, Defect) AND updated >= -1h'
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
            />
            <p className="mt-1 text-xs text-slate-400">Paste JQL from Jira. Left empty until you enter or pick an example.</p>
            <button
              type="button"
              onClick={() => setShowExamples((v) => !v)}
              className="mt-1 text-xs font-medium text-blue-600 hover:text-blue-700"
            >
              {showExamples ? "▾" : "▸"} JQL examples
            </button>
            {showExamples && (
              <ul className="mt-2 space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-2">
                {JQL_EXAMPLES.map((ex) => (
                  <li key={ex.label}>
                    <button
                      type="button"
                      onClick={() => setJql(ex.jql)}
                      disabled={busy}
                      className="block w-full rounded px-2 py-1 text-left text-xs text-slate-600 hover:bg-white hover:text-blue-700 disabled:opacity-60"
                    >
                      <span className="font-medium">{ex.label}</span>
                      <code className="ml-1 text-slate-400">{ex.jql}</code>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-sm text-slate-600" htmlFor="custom-jql-sync-type">
                Sync Type
              </label>
              <select
                id="custom-jql-sync-type"
                disabled
                value="custom"
                className="mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              >
                <option value="custom">Custom JQL</option>
              </select>
            </div>
            <div>
              <label className="block text-sm text-slate-600" htmlFor="custom-jql-batch-size">
                Batch Size
              </label>
              <select
                id="custom-jql-batch-size"
                value={batchSize}
                onChange={(e) => setBatchSize(Number(e.target.value))}
                disabled={busy}
                className="mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              >
                {BATCH_SIZE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} / batch
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm text-slate-600" htmlFor="custom-jql-max-issues">
                Max Issues
              </label>
              <input
                id="custom-jql-max-issues"
                type="number"
                min={1}
                max={100000}
                value={maxIssues}
                onChange={(e) => setMaxIssues(Number(e.target.value))}
                disabled={busy}
                className="mt-1 w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={runSyncWithDatabase}
              disabled={busy || !jql.trim()}
              className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {running === "sync" ? "Syncing…" : "Sync with Database"}
            </button>
            <button
              type="button"
              onClick={runPreviewOnly}
              disabled={busy || !jql.trim()}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              {running === "preview" ? "Previewing…" : "Preview Only"}
            </button>
            <button
              type="button"
              onClick={saveConfiguration}
              disabled={busy}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              {running === "saving" ? "Saving…" : "Save Configuration"}
            </button>
            <button
              type="button"
              onClick={clearJql}
              disabled={busy}
              className="text-sm font-medium text-slate-400 hover:text-slate-600 disabled:opacity-60"
            >
              Clear JQL
            </button>
          </div>

          {status && (
            <p className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>{status.msg}</p>
          )}

          {progress && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-semibold text-slate-900">Sync progress</p>
                <span
                  className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${statusPillTone(progressStatus)}`}
                >
                  {progressStatus === "running" ? "Running" : progressStatus === "failed" ? "Failed" : "Completed"}
                </span>
              </div>
              <p className="text-xs text-slate-500">{progress.done ? "—" : `Batch ${progress.batchIndex}`}</p>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-sky-400 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <p className="text-xs font-medium text-slate-600">
                {pct}% · {progress.totalProcessed} / {progress.expectedTotal ?? "?"} processed
              </p>
              {finalJson && (
                <pre className="mt-1 overflow-auto rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800">
                  {JSON.stringify(finalJson, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400">
          Web sync/backfill is disabled — set <code className="bg-slate-100 px-1 rounded">ALLOW_WEB_MIGRATE=true</code> to enable.
        </p>
      )}
    </section>
  );
}
