"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import LineChart, { type LineSeries } from "@/components/performance/LineChart";
import { STATE_LABELS, type HealthState, type Severity } from "@/lib/performance/dataHealth";
import type { DataHealthReport, QualityResult, QualityRow, RunView, SourceReport } from "@/lib/performance/dataHealthLoad";

const STATE_STYLE: Record<HealthState, string> = {
  healthy: "border-emerald-200 bg-emerald-50 text-emerald-700",
  stale: "border-amber-200 bg-amber-50 text-amber-800",
  failed: "border-red-200 bg-red-50 text-red-700",
  unknown: "border-slate-200 bg-slate-100 text-slate-600",
  not_tracked: "border-slate-200 bg-slate-50 text-slate-500",
};
const STATE_DOT: Record<HealthState, string> = {
  healthy: "bg-emerald-500",
  stale: "bg-amber-500",
  failed: "bg-red-500",
  unknown: "bg-slate-400",
  not_tracked: "bg-slate-300",
};
const SEVERITY_STYLE: Record<Severity, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-700",
  info: "border-sky-200 bg-sky-50 text-sky-700",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  error: "border-red-200 bg-red-50 text-red-700",
};
const SEVERITY_LABEL: Record<Severity, string> = { ok: "OK", info: "Info", warning: "Needs attention", error: "Problem" };
const RUN_DOT: Record<string, string> = { success: "bg-emerald-500", warning: "bg-amber-500", failed: "bg-red-500", running: "bg-sky-400" };

const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
const H2 = "text-sm font-semibold uppercase tracking-wide text-slate-500";

function StatePill({ state }: { state: HealthState }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATE_STYLE[state]}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[state]}`} />
      {STATE_LABELS[state]}
    </span>
  );
}

const NOT_TRACKED = <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">Not tracked</span>;

function fmtDateTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
}
function fmtAge(ms: number | null): string {
  if (ms === null) return "never";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(ms / 86_400_000)} days ago`;
}
function fmtDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 90) return `${seconds} s`;
  return `${Math.round(seconds / 60)} min`;
}
const fmtCount = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-GB"));

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1.5 text-sm last:border-b-0">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-900">{children}</dd>
    </div>
  );
}

function SourceCard({ s }: { s: SourceReport }) {
  const stale = s.schedule.staleAfterMs;
  return (
    <section aria-labelledby={`src-${s.key}`} className={CARD}>
      <div className="flex items-start justify-between gap-3">
        <h3 id={`src-${s.key}`} className="text-base font-semibold text-slate-900">
          {s.label}
        </h3>
        <StatePill state={s.state} />
      </div>
      <p className="mt-1 text-sm text-slate-600">{s.reason}</p>
      <dl className="mt-3">
        <Field label="Integration">{s.integration}</Field>
        <Field label="Last attempt">
          {s.attemptsTracked ? (
            s.lastAttempt ? (
              <span className={s.lastAttempt.status === "failed" ? "text-red-700" : ""}>
                {s.lastAttempt.status === "running" ? "Running since " : ""}
                {fmtDateTime(s.lastAttempt.startedAt)} · {s.lastAttempt.status}
              </span>
            ) : (
              "None recorded"
            )
          ) : (
            NOT_TRACKED
          )}
        </Field>
        <Field label="Last successful sync">
          {s.lastSuccessAt ? `${fmtDateTime(s.lastSuccessAt)} (${fmtAge(s.ageMs)})` : "Never recorded"}
        </Field>
        <Field label="Expected interval">{s.schedule.label ?? <span className="font-normal text-slate-500">Not established</span>}</Field>
        <Field label="Stale after">{stale ? `${Math.round(stale / 3_600_000)} h` : "—"}</Field>
        <Field label="Last duration">{s.attemptsTracked ? fmtDuration(s.lastAttempt?.durationSeconds ?? null) : NOT_TRACKED}</Field>
        <Field label={s.stored ? s.stored.label : "Records processed (last success)"}>
          {s.stored ? fmtCount(s.stored.count) : s.attemptsTracked ? fmtCount(s.lastRecords) : NOT_TRACKED}
        </Field>
        {s.consecutiveFailures !== null && <Field label="Consecutive failures">{s.consecutiveFailures}</Field>}
      </dl>
      {s.schedule.reason && <p className="mt-2 text-xs text-slate-500">{s.schedule.reason}</p>}
      {s.limitations.map((l) => (
        <p key={l} className="mt-2 rounded-md bg-slate-50 p-2 text-xs text-slate-600">
          {l}
        </p>
      ))}
    </section>
  );
}

function QualityRows({ id }: { id: string }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ok"; total: number; rows: QualityRow[]; limit: number }>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/settings/data-health/records?check=${encodeURIComponent(id)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.success) setState({ status: "error", message: data.message ?? "Could not load these records." });
        else setState({ status: "ok", total: data.total, rows: data.rows, limit: data.limit });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", message: "Network error. Please try again." });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (state.status === "loading") return <p className="px-4 py-3 text-sm text-slate-500">Loading records…</p>;
  if (state.status === "error") return <p role="alert" className="px-4 py-3 text-sm text-red-700">{state.message}</p>;
  if (state.rows.length === 0) return <p className="px-4 py-3 text-sm text-slate-500">No records match any more.</p>;
  return (
    <div className="px-4 pb-3">
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white text-sm">
        {state.rows.map((r, i) => (
          <li key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-3 py-1.5">
            <span className="font-medium text-slate-900">{r.title}</span>
            <span className="break-all text-slate-600">{r.detail}</span>
          </li>
        ))}
      </ul>
      {state.total > state.rows.length && <p className="mt-1.5 text-xs text-slate-500">Showing the first {state.limit} of {state.total.toLocaleString("en-GB")}.</p>}
    </div>
  );
}

function QualityItem({ q, canList }: { q: QualityResult; canList: boolean }) {
  const [open, setOpen] = useState(false);
  const actionable = q.count !== null && q.count > 0;
  return (
    <li className="border-b border-slate-100 last:border-b-0">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-slate-900">{q.title}</div>
          <div className="text-xs text-slate-500">{q.note ?? q.description}</div>
        </div>
        <span className="w-16 text-right text-lg font-semibold tabular-nums text-slate-900">{q.count === null ? "—" : q.count.toLocaleString("en-GB")}</span>
        <span className={`w-32 rounded-full border px-2.5 py-0.5 text-center text-xs font-medium ${q.count === null ? STATE_STYLE.unknown : SEVERITY_STYLE[q.severity]}`}>
          {q.count === null ? "Not checked" : SEVERITY_LABEL[q.severity]}
        </span>
        <button
          type="button"
          disabled={!actionable || !canList}
          title={!canList && actionable ? "Record lists are not available with a limited performance visibility." : undefined}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="w-24 rounded-lg border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {open ? "Hide" : "View records"}
        </button>
      </div>
      {open && actionable && canList && <QualityRows id={q.id} />}
    </li>
  );
}

function RunDots({ runs }: { runs: RunView[] }) {
  // Newest first in the data; drawn oldest to newest so the line reads left to right in time.
  const ordered = [...runs].reverse();
  return (
    <div className="flex flex-wrap gap-1" role="img" aria-label={`Last ${runs.length} attempts, oldest to newest: ${ordered.map((r) => r.status).join(", ")}`}>
      {ordered.map((r) => (
        <span key={r.id} title={`${fmtDateTime(r.startedAt)} · ${r.status}`} className={`h-3 w-3 rounded-sm ${RUN_DOT[r.status] ?? "bg-slate-300"}`} />
      ))}
    </div>
  );
}

/**
 * One point per day: the last completed run of that day, so two runs on one day do not draw a vertical line. Failed runs are left
 * out on purpose: a run that was abandoned and closed later has a "duration" that is the wait, not the work.
 */
function dailySeries(name: string, color: string, runs: RunView[], pick: (r: RunView) => number | null): LineSeries {
  const byDay = new Map<string, number>();
  for (const r of [...runs].reverse()) {
    const value = pick(r);
    if ((r.status !== "success" && r.status !== "warning") || value === null) continue;
    byDay.set(r.startedAt.slice(0, 10), value);
  }
  return { name, color, points: [...byDay.entries()].map(([date, value]) => ({ date, value })) };
}

function History({ sources }: { sources: SourceReport[] }) {
  const tracked = sources.filter((s) => s.attemptsTracked);
  const anyRuns = tracked.some((s) => s.runs.length > 0);
  const colors: Record<string, string> = { jira: "#2563eb", github: "#16a34a" };
  const durations = tracked.map((s) => dailySeries(s.label, colors[s.key], s.runs, (r) => r.durationSeconds));
  const records = tracked.map((s) => dailySeries(s.label, colors[s.key], s.runs, (r) => r.records));
  const errors = tracked.flatMap((s) => s.recentErrors.map((e) => ({ ...e, label: s.label }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  const gaps = tracked.flatMap((s) => s.gaps.map((g) => ({ ...g, label: s.label })));

  return (
    <section aria-labelledby="history" className="space-y-4">
      <h2 id="history" className={H2}>Synchronization history</h2>
      {!anyRuns ? (
        <div className={`${CARD} text-sm text-slate-600`}>No synchronization attempts have been recorded yet, so there is no history to show.</div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {tracked.map((s) => (
              <div key={s.key} className={CARD}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{s.label}: last {s.runs.length} attempts</h3>
                  <span className={`text-xs ${s.consecutiveFailures ? "font-medium text-red-700" : "text-slate-500"}`}>
                    {s.consecutiveFailures ? `${s.consecutiveFailures} failed in a row` : "no failures in a row"}
                  </span>
                </div>
                {s.runs.length === 0 ? <p className="text-sm text-slate-500">Nothing recorded.</p> : <RunDots runs={s.runs} />}
                <p className="mt-2 text-xs text-slate-500">
                  <span className="mr-2 inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> success</span>
                  <span className="mr-2 inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-red-500" /> failed</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-500" /> warnings</span>
                </p>
              </div>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className={CARD}>
              <h3 className="mb-2 text-sm font-semibold text-slate-900">Duration of each successful run (seconds)</h3>
              <LineChart title="Sync duration in seconds" series={durations.filter((s) => s.points.length > 0)} />
            </div>
            <div className={CARD}>
              <h3 className="mb-2 text-sm font-semibold text-slate-900">Records processed per successful run</h3>
              <LineChart title="Records processed per run" series={records.filter((s) => s.points.length > 0)} />
              <p className="mt-2 text-xs text-slate-500">Jira counts issues checked; GitHub counts events saved. Not comparable between sources. Confluence does not record either.</p>
            </div>
          </div>
        </>
      )}

      <div className={CARD}>
        <h3 className="mb-2 text-sm font-semibold text-slate-900">Recent errors</h3>
        {errors.length === 0 ? (
          <p className="text-sm text-slate-500">No failed attempts with an error message in the recorded history. Confluence failures are not recorded.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {errors.map((e) => (
              <li key={`${e.label}-${e.at}`} className="rounded-lg border border-red-100 bg-red-50/50 p-2.5">
                <div className="text-xs text-slate-500">{e.label} · {fmtDateTime(e.at)}</div>
                <div className="break-words text-red-800">{e.error}</div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={CARD}>
        <h3 className="mb-1 text-sm font-semibold text-slate-900">Gaps in the last 60 days</h3>
        {gaps.length === 0 ? (
          <p className="text-sm text-slate-500">No stretch between two successful syncs was longer than the schedule allows.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {gaps.map((g) => (
              <li key={`${g.label}-${g.from}`} className="flex flex-wrap justify-between gap-2">
                <span className="font-medium text-slate-900">{g.label}</span>
                <span className="text-slate-600">{fmtDateTime(g.from)} → {fmtDateTime(g.to)} ({g.hours} h)</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-slate-500">{tracked[0]?.gapNote}</p>
      </div>
    </section>
  );
}

export default function DataHealthView({ report, canListRecords = true }: { report: DataHealthReport | null; canListRecords?: boolean }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();

  if (!report) {
    return (
      <div role="alert" className={`${CARD} space-y-3`}>
        <h1 className="text-xl font-semibold text-slate-900">Data Health</h1>
        <p className="text-sm text-red-700">The report could not be loaded. Nothing has been changed.</p>
        <button type="button" onClick={() => startRefresh(() => router.refresh())} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
          Try again
        </button>
      </div>
    );
  }

  const cards: { state: HealthState; label: string }[] = [
    { state: "healthy", label: "Healthy" },
    { state: "stale", label: "Stale" },
    { state: "failed", label: "Failed" },
    { state: "unknown", label: "Unknown" },
  ];
  const flagged = report.quality.filter((q) => q.count !== null && q.count > 0);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold text-slate-900">Data Health</h1>
            <StatePill state={report.overall} />
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Latest successful sync: <span className="font-medium text-slate-700">{fmtDateTime(report.latestUpdateAt)}</span> · Checked {fmtDateTime(report.generatedAt)}
          </p>
          <p className="mt-1 text-sm text-slate-500">Read-only. Everything here comes from records the app already keeps; no request is made to Jira, GitHub or Confluence.</p>
        </div>
        <button
          type="button"
          onClick={() => startRefresh(() => router.refresh())}
          disabled={refreshing}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {refreshing ? "Checking…" : "Check again"}
        </button>
      </header>

      <section aria-label="Sources by state" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map((c) => (
          <div key={c.state} className={`rounded-xl border p-4 ${STATE_STYLE[c.state]}`}>
            <div className="text-xs font-medium uppercase tracking-wide opacity-80">{c.label}</div>
            <div className="mt-1 text-3xl font-bold tabular-nums">{report.counts[c.state]}</div>
            <div className="text-xs opacity-80">{report.counts[c.state] === 1 ? "source" : "sources"}</div>
          </div>
        ))}
      </section>

      <section aria-labelledby="sources" className="space-y-3">
        <h2 id="sources" className={H2}>Sources</h2>
        <div className="grid gap-4 lg:grid-cols-3">
          {report.sources.map((s) => (
            <SourceCard key={s.key} s={s} />
          ))}
        </div>
      </section>

      <section aria-labelledby="quality" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="quality" className={H2}>Data quality</h2>
          <span className="text-sm text-slate-500">
            {flagged.length === 0 ? "No issues found by these checks." : `${flagged.length} of ${report.quality.length} checks found something.`}
          </span>
        </div>
        {!canListRecords && <p className="text-xs text-slate-500">Your performance visibility is limited, so record lists are not available to you. The counts are organisation-wide.</p>}
        <ul className="rounded-xl border border-slate-200 bg-white shadow-sm">
          {report.quality.map((q) => (
            <QualityItem key={q.id} q={q} canList={canListRecords} />
          ))}
        </ul>
      </section>

      <History sources={report.sources} />

      <section aria-labelledby="limits" className={`${CARD} space-y-2`}>
        <h2 id="limits" className={H2}>What this page cannot tell you</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
          {report.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
