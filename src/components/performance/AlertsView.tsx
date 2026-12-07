"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import LineChart from "@/components/performance/LineChart";
import type { AlertEvaluation, AlertSummary, Lifecycle, Period, RuleId, Severity } from "@/lib/performance/alerts/engine";

type Payload = {
  success: true;
  enabled: boolean;
  evaluatedAt: string;
  windowDays: number;
  lagDays: number;
  periods: { current: Period; previous: Period; before: Period } | null;
  scopeNote: string | null;
  evaluations: AlertEvaluation[];
  summary: AlertSummary;
  unsupported: { id: string; title: string; reason: string }[];
  can_configure: boolean;
};

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: Payload };

const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
const SELECT = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700";

const LIFE_LABEL: Record<Lifecycle, string> = { active: "Active", no_longer_breached: "No longer breached", clear: "Not breached", unknown: "Not evaluated" };
const LIFE_STYLE: Record<Lifecycle, string> = {
  active: "border-red-200 bg-red-50 text-red-700",
  no_longer_breached: "border-emerald-200 bg-emerald-50 text-emerald-700",
  clear: "border-slate-200 bg-slate-50 text-slate-600",
  unknown: "border-slate-200 bg-slate-100 text-slate-500",
};
const SEV_STYLE: Record<Severity, string> = { critical: "border-red-300 bg-red-100 text-red-800", warning: "border-amber-200 bg-amber-50 text-amber-800" };

const fmtDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const fmtPeriod = (p: Period | null) => (p ? `${fmtDate(p.start)} to ${fmtDate(p.end)}` : "—");
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** A value in the unit the rule uses: rates are fractions, shares are already percent, the rest are plain numbers. */
function fmtValue(e: AlertEvaluation, v: number | null): string {
  if (v === null) return "—";
  if (e.thresholdUnit === "pp") return `${Math.round(v * 1000) / 10}%`;
  if (e.thresholdUnit === "percent") return `${v}%`;
  if (e.thresholdUnit === "ratio") return `${v}× the interval`;
  return v.toLocaleString("en-GB");
}
function fmtThreshold(e: AlertEvaluation): string {
  if (e.thresholdUnit === "pp") return `${e.threshold} percentage points`;
  if (e.thresholdUnit === "percent") return `${e.threshold}%`;
  if (e.thresholdUnit === "ratio") return `${e.threshold}× the expected interval`;
  return `${e.threshold}`;
}

function Detail({ e }: { e: AlertEvaluation }) {
  const trend =
    e.thresholdUnit === "pp" && e.history.filter((h) => h.value !== null).length >= 2
      ? [{ name: e.scope.label, color: "#2563eb", points: e.history.filter((h) => h.value !== null).map((h) => ({ date: h.period.end, value: Math.round((h.value as number) * 1000) / 10 })) }]
      : null;
  return (
    <div className="space-y-3 border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-sm">
      <p className="text-slate-700">{e.explanation}</p>
      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        <Row k="Current period" v={fmtPeriod(e.currentPeriod)} />
        <Row k="Compared with" v={e.previousPeriod ? fmtPeriod(e.previousPeriod) : "—"} />
        <Row k="Current value" v={`${fmtValue(e, e.currentValue)}${e.sample.current !== null ? ` (${e.sample.current.toLocaleString("en-GB")} observations)` : ""}`} />
        {e.previousPeriod && <Row k="Previous value" v={`${fmtValue(e, e.previousValue)}${e.sample.previous !== null ? ` (${e.sample.previous.toLocaleString("en-GB")} observations)` : ""}`} />}
        {e.absoluteChange !== null && <Row k="Change" v={`${e.absoluteChange > 0 ? "+" : ""}${e.absoluteChange} percentage points${e.relativeChange !== null ? ` (${e.relativeChange > 0 ? "+" : ""}${Math.round(e.relativeChange * 100)}% of the earlier value)` : ""}`} />}
        <Row k="Threshold" v={fmtThreshold(e)} />
        <Row k="Data freshness" v={e.dataFreshness[0].toUpperCase() + e.dataFreshness.slice(1)} />
        <Row k="Evaluated" v={fmtDateTime(e.evaluatedAt)} />
      </dl>
      {e.reason && <p className="rounded-md bg-white p-2 text-xs text-slate-600">Why it was not judged: {e.reason}.</p>}
      {trend && (
        <div className="max-w-xl">
          <div className="mb-1 text-xs font-medium text-slate-500">Value by period, oldest to newest (%)</div>
          <LineChart title={`${e.kpiName}: ${e.scope.label}`} series={trend} />
        </div>
      )}
      <p className="text-xs text-slate-500">An alert is a prompt to look, not a verdict. It describes a group&apos;s figures over a period, never a person&apos;s performance.</p>
      <Link href={e.link} className="inline-block text-sm font-medium text-blue-700 hover:underline">
        Investigate →
      </Link>
    </div>
  );
}
const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3 border-b border-slate-100 py-1">
    <dt className="text-slate-500">{k}</dt>
    <dd className="text-right font-medium text-slate-900">{v}</dd>
  </div>
);

function AlertRow({ e }: { e: AlertEvaluation }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-slate-100 last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${LIFE_STYLE[e.lifecycle]}`}>{LIFE_LABEL[e.lifecycle]}</span>
        {e.lifecycle === "active" && <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${SEV_STYLE[e.severity]}`}>{e.severity === "critical" ? "Critical" : "Warning"}</span>}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-slate-900">{e.lifecycle === "active" ? e.title : e.kpiName}</span>
          <span className="block text-xs text-slate-500">
            {e.scope.label} · {e.status === "insufficient_data" ? `not evaluated: ${e.reason}` : e.explanation}
          </span>
        </span>
        <span aria-hidden className="text-slate-400">{open ? "▴" : "▾"}</span>
      </button>
      {open && <Detail e={e} />}
    </li>
  );
}

export default function AlertsView() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [status, setStatus] = useState("active");
  const [severity, setSeverity] = useState("all");
  const [rule, setRule] = useState("all");
  const [scope, setScope] = useState("all");

  const run = useCallback(async () => {
    setLoad({ status: "loading" });
    try {
      const res = await fetch("/api/performance/alerts", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) setLoad({ status: "error", message: data.message ?? "The alerts could not be loaded." });
      else setLoad({ status: "ok", data });
    } catch {
      setLoad({ status: "error", message: "Network error. Please try again." });
    }
  }, []);
  useEffect(() => {
    // Deferred so the effect itself does not set state synchronously.
    const t = setTimeout(() => void run(), 0);
    return () => clearTimeout(t);
  }, [run]);

  const data = load.status === "ok" ? load.data : null;
  const rules = useMemo(() => [...new Map((data?.evaluations ?? []).map((e) => [e.ruleId, e.kpiName])).entries()] as [RuleId, string][], [data]);
  const scopes = useMemo(() => [...new Set((data?.evaluations ?? []).map((e) => e.scope.label))].sort(), [data]);
  const shown = (data?.evaluations ?? []).filter(
    (e) =>
      (status === "all" || (status === "not_evaluated" ? e.lifecycle === "unknown" : e.lifecycle === status)) &&
      (severity === "all" || e.severity === severity) &&
      (rule === "all" || e.ruleId === rule) &&
      (scope === "all" || e.scope.label === scope)
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Alerts</h1>
        <p className="mt-1 text-sm text-slate-500">
          KPI changes and data problems worth a look. Alerts are worked out when you open this page from figures the app already holds; this is not continuous monitoring and nothing is sent anywhere.
        </p>
      </header>

      {load.status === "loading" && <div className={`${CARD} text-sm text-slate-500`}>Evaluating alerts…</div>}

      {load.status === "error" && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-sm text-red-700">{load.message} This does not mean there are no alerts.</p>
          <button type="button" onClick={() => void run()} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
            Try again
          </button>
        </div>
      )}

      {data && !data.enabled && (
        <div className={`${CARD} space-y-2 text-sm text-slate-600`}>
          <p className="font-medium text-slate-900">KPI alerts are switched off.</p>
          <p>Nothing is being evaluated. An administrator can review the rules and turn them on in Settings.</p>
          {data.can_configure && <Link href="/settings/alerts" className="font-medium text-blue-700 hover:underline">Open KPI Alerts settings →</Link>}
        </div>
      )}

      {data && data.enabled && (
        <>
          <section aria-label="Summary" className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ["Active", data.summary.active, "border-slate-200 bg-white text-slate-900"],
              ["Critical", data.summary.critical, data.summary.critical ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-900"],
              ["Warning", data.summary.warning, data.summary.warning ? "border-amber-200 bg-amber-50 text-amber-800" : "border-slate-200 bg-white text-slate-900"],
              ["No longer breached", data.summary.noLongerBreached, "border-slate-200 bg-white text-slate-900"],
              ["Not evaluated", data.summary.notEvaluated, "border-slate-200 bg-white text-slate-500"],
            ].map(([label, n, tone]) => (
              <div key={label as string} className={`rounded-xl border p-4 ${tone}`}>
                <div className="text-xs font-medium uppercase tracking-wide opacity-80">{label}</div>
                <div className="mt-1 text-3xl font-bold tabular-nums">{n as number}</div>
              </div>
            ))}
          </section>

          <section className={`${CARD} space-y-1 text-sm text-slate-600`}>
            {data.periods ? (
              <p>
                Completion and carry-over compare issues created <strong>{fmtPeriod(data.periods.current)}</strong> with <strong>{fmtPeriod(data.periods.previous)}</strong>. They end {data.lagDays} days ago on purpose: a recent period is still maturing, so comparing it with an older one would show a fall that is only age. &ldquo;No longer breached&rdquo; means the previous comparison would have breached its threshold and this one does not. It is recalculated from today&apos;s data; it is not a record of an alert that was shown or acted on earlier, because no alert history is kept.
              </p>
            ) : (
              <p>No period comparison is configured: only data-reliability rules are on.</p>
            )}
            {data.scopeNote && <p>{data.scopeNote}</p>}
            <p className="text-xs text-slate-500">Evaluated {fmtDateTime(data.evaluatedAt)}. Acknowledging or muting an alert is not available yet.</p>
          </section>

          <section aria-label="Filters" className="flex flex-wrap items-center gap-2">
            <label className="text-xs text-slate-500">
              Status{" "}
              <select className={SELECT} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="active">Active</option>
                <option value="no_longer_breached">No longer breached</option>
                <option value="clear">Not breached</option>
                <option value="not_evaluated">Not evaluated</option>
                <option value="all">All</option>
              </select>
            </label>
            <label className="text-xs text-slate-500">
              Severity{" "}
              <select className={SELECT} value={severity} onChange={(e) => setSeverity(e.target.value)}>
                <option value="all">All</option>
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
              </select>
            </label>
            <label className="text-xs text-slate-500">
              KPI{" "}
              <select className={SELECT} value={rule} onChange={(e) => setRule(e.target.value)}>
                <option value="all">All</option>
                {rules.map(([id, title]) => (
                  <option key={id} value={id}>{title}</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-slate-500">
              Scope{" "}
              <select className={SELECT} value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">All</option>
                {scopes.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => void run()} className="ml-auto rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              Evaluate again
            </button>
          </section>

          {shown.length === 0 ? (
            <div className={`${CARD} text-sm text-slate-600`}>
              {data.evaluations.length === 0
                ? "No rule produced a result. Check that at least one rule is enabled."
                : status === "active"
                  ? "No active alerts. Change the status filter to see what was checked."
                  : "Nothing matches these filters."}
            </div>
          ) : (
            <ul className="rounded-xl border border-slate-200 bg-white shadow-sm">
              {shown.map((e) => (
                <AlertRow key={e.dedupeKey} e={e} />
              ))}
            </ul>
          )}

          <section className={`${CARD} space-y-1`}>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Not available</h2>
            <ul className="space-y-1 text-sm text-slate-600">
              {data.unsupported.map((u) => (
                <li key={u.id}>
                  <span className="font-medium text-slate-800">{u.title}.</span> {u.reason}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
