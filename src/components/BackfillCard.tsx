"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { IntegrityReport } from "@/lib/performance/audit";
import { jiraSyncJql, jiraSyncWindow, liveSearchJql } from "@/lib/performance/jiraJql";

// One integrity metric (count + a few sample issue keys); green at zero.
function IntegrityMetric({
  label,
  data,
  total,
}: {
  label: string;
  data: { count: number; sample: string[] };
  total: number;
}) {
  const pct = total > 0 ? Math.round((data.count / total) * 100) : 0;
  return (
    <div>
      <span className={data.count ? "text-amber-700" : "text-emerald-700"}>
        <strong>{data.count}</strong> {label}
        {data.count ? ` (${pct}%)` : ""}
      </span>
      {data.sample.length > 0 && (
        <span className="block text-xs text-slate-400">e.g. {data.sample.slice(0, 8).join(", ")}</span>
      )}
    </div>
  );
}

type Props = {
  enabled: boolean;
  historyCount: number;
  issueCount: number;
  defaultSyncStartDate: string;
  lastSyncAt: string | null;
};

export default function BackfillCard({
  enabled,
  historyCount,
  issueCount,
  defaultSyncStartDate,
  lastSyncAt,
}: Props) {
  const router = useRouter();
  const [running, setRunning] = useState<"sync" | "backfill" | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [syncStart, setSyncStart] = useState(defaultSyncStartDate);
  const [resetOnBackfill, setResetOnBackfill] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [audit, setAudit] = useState<IntegrityReport | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  async function runAudit() {
    setAuditing(true);
    setAuditError(null);
    try {
      const res = await fetch("/api/performance/audit");
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) setAudit(data.report as IntegrityReport);
      else setAuditError(data?.message ?? `Audit failed (HTTP ${res.status}).`);
    } catch {
      setAuditError("Network error — please try again.");
    } finally {
      setAuditing(false);
    }
  }

  async function run(kind: "sync" | "backfill", reset = false) {
    if (
      reset &&
      !window.confirm(
        "Reset & rebuild will soft-delete issues and dimension rows that are no " +
          "longer in Jira history (users and status reference IDs are preserved). Continue?"
      )
    ) {
      return;
    }
    setRunning(kind);
    setStatus(null);
    const body =
      kind === "sync"
        ? JSON.stringify({ start_date: syncStart })
        : reset
          ? JSON.stringify({ reset: true })
          : null;
    try {
      const res = await fetch(`/api/performance/${kind}`, {
        method: "POST",
        ...(body ? { headers: { "Content-Type": "application/json" }, body } : {}),
      });
      // Timeouts/crashes return a non-JSON error page — don't let the parse
      // failure masquerade as a network error.
      let data: { success?: boolean; message?: string } | null = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      setStatus({
        ok: res.ok && Boolean(data?.success),
        msg:
          data?.message ??
          (res.ok
            ? "Completed."
            : `Request failed (HTTP ${res.status}) — likely a server timeout. ` +
              "The run may be too heavy for one invocation; try a narrower date range, " +
              "or re-run — repeated runs make incremental progress."),
      });
      router.refresh();
    } catch {
      setStatus({ ok: false, msg: "Network error — the connection dropped. Please try again." });
    } finally {
      setRunning(null);
    }
  }

  return (
    <section className="bg-white rounded-xl shadow-sm p-6 border border-amber-200">
      <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-2">
        Jira sync &amp; backfill <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">admin</span>
      </h2>
      <p className="text-sm text-slate-500 mb-4">
        <strong className="text-slate-700">Sync from Jira</strong> pulls issues created on/after the
        chosen date into the raw history table, then rebuilds the reporting tables.
        The date defaults to 14 days ago.{" "}
        <strong className="text-slate-700">Run backfill</strong> only rebuilds the reporting tables
        (star schema) from the existing raw history — it does not contact Jira.
      </p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-slate-600 mb-4">
        <span><strong className="text-slate-900">{historyCount}</strong> raw history rows</span>
        <span><strong className="text-slate-900">{issueCount}</strong> issues in star schema</span>
        <span>
          Last sync:{" "}
          <strong className="text-slate-900">
            {lastSyncAt ? new Date(lastSyncAt).toLocaleString() : "never"}
          </strong>
        </span>
      </div>
      {enabled ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm text-slate-600" htmlFor="sync-start-date">
              Pull issues created since
            </label>
            <input
              id="sync-start-date"
              type="date"
              value={syncStart}
              onChange={(e) => setSyncStart(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <button
              onClick={() => run("sync")}
              disabled={running !== null || !syncStart}
              className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {running === "sync" ? "Syncing from Jira…" : "Sync from Jira"}
            </button>
            <button
              onClick={() => run("backfill", resetOnBackfill)}
              disabled={running !== null || historyCount === 0}
              className="rounded-lg bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60 transition-colors"
            >
              {running === "backfill"
                ? resetOnBackfill
                  ? "Resetting & rebuilding…"
                  : "Running backfill…"
                : resetOnBackfill
                  ? "Reset & rebuild"
                  : "Run backfill"}
            </button>
            <label className="flex items-center gap-1.5 text-sm text-slate-600" title="Soft-delete issues and dimension rows no longer in Jira history. Users and status reference IDs are preserved.">
              <input
                type="checkbox"
                checked={resetOnBackfill}
                onChange={(e) => setResetOnBackfill(e.target.checked)}
                disabled={running !== null}
              />
              Reset (purge orphans)
            </label>
            {historyCount === 0 && (
              <span className="text-sm text-slate-400">No history rows to backfill yet.</span>
            )}
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">JQL this sync will run</p>
            <code className="block text-xs text-slate-800 break-all">
              {syncStart ? liveSearchJql(syncStart, null, "created") : "Pick a start date."}
            </code>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 pt-1">
              Automatic cron
            </p>
            <code className="block text-xs text-slate-800 break-all">
              {jiraSyncJql(jiraSyncWindow(lastSyncAt))}
            </code>
          </div>
          {status && (
            <p className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>
              {status.msg}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400">
          Web sync/backfill is disabled — set <code className="bg-slate-100 px-1 rounded">ALLOW_WEB_MIGRATE=true</code> to enable.
        </p>
      )}

      {/* Read-only data-integrity audit — always available (mutates nothing). */}
      <div className="mt-6 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={runAudit}
            disabled={auditing}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            {auditing ? "Auditing…" : "Audit data integrity"}
          </button>
          <span className="text-xs text-slate-400">
            Read-only check of the raw history — missing status category / time-in-status and people that don&apos;t resolve to a Jira user.
          </span>
        </div>
        {auditError && <p className="mt-2 text-sm text-red-600">{auditError}</p>}
        {audit && (
          <div className="mt-3 space-y-1 text-sm text-slate-600">
            <div>
              <strong className="text-slate-900">{audit.totalIssues}</strong> issues checked ·{" "}
              <span className="text-slate-400">{new Date(audit.generatedAt).toLocaleString()}</span>
            </div>
            <IntegrityMetric label="missing status category" data={audit.missingStatusCategory} total={audit.totalIssues} />
            <IntegrityMetric label="missing time-in-status" data={audit.missingChartTimeInStatus} total={audit.totalIssues} />
            <div>
              <span className={audit.unresolvedPersons.issueCount ? "text-amber-700" : "text-emerald-700"}>
                <strong>{audit.unresolvedPersons.issueCount}</strong> issues with unresolved people
              </span>
              {audit.unresolvedPersons.issueCount > 0 && (
                <span className="text-slate-400">
                  {" "}
                  —{" "}
                  {Object.entries(audit.unresolvedPersons.byField)
                    .filter(([, n]) => n > 0)
                    .map(([f, n]) => `${f}: ${n}`)
                    .join(", ")}
                </span>
              )}
              {audit.unresolvedPersons.sample.length > 0 && (
                <span className="block text-xs text-slate-400">
                  e.g. {audit.unresolvedPersons.sample.slice(0, 8).join(", ")}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
