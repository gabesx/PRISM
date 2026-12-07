"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BarChart } from "./Charts";
import Drilldown from "./Drilldown";
import { buildCards } from "./cards";
import { DefinitionDrawer, MetricCard } from "./MetricCard";
import {
  api, BTN, buildQuery, CARD, defaultPeriod, fmtBucket, fmtDateTime, fmtHours, fmtPct, periodDays, periodProblem, SELECT, suggestBucket, type Bucket, type Summary,
} from "./shared";
import type { MetricKey } from "@/lib/delivery/dora/definitions";

type Load = { status: "loading" } | { status: "off" } | { status: "error"; message: string } | { status: "ok"; data: Summary };
const BUCKETS: { id: Bucket; label: string }[] = [{ id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }];
const INPUT = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";

function Inner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const fallback = useMemo(() => defaultPeriod(new Date()), []);
  const from = params.get("from") ?? fallback.from;
  const to = params.get("to") ?? fallback.to;
  const bucketParam = params.get("bucket");
  const bucket: Bucket = bucketParam === "day" || bucketParam === "week" || bucketParam === "month" ? bucketParam : suggestBucket(periodDays(from, to) ?? 30);
  const repository = params.get("repository") ?? "";
  const squad = params.get("squad") ?? "";
  const service = params.get("service") ?? "";
  const problem = periodProblem(from, to);
  const query = buildQuery({ from, to, bucket, repository, squad, service });

  const [done, setDone] = useState<{ key: string; load: Load } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [explain, setExplain] = useState<MetricKey | null>(null);
  const key = `${nonce}|${query}`;
  useEffect(() => {
    if (problem) return;
    let cancelled = false;
    api<Summary>(`/api/performance/delivery/dora?${query}`).then((r) => {
      if (cancelled) return;
      const load: Load = r.ok ? { status: "ok", data: r.data } : r.status === 404 && /switched off/i.test(r.message) ? { status: "off" } : { status: "error", message: r.message };
      setDone({ key, load });
    });
    return () => { cancelled = true; };
  }, [query, key, problem]);
  const load: Load = problem ? { status: "error", message: problem } : done?.key === key ? done.load : { status: "loading" };

  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set(k, v); else p.delete(k);
    router.replace(p.toString() ? `${pathname}?${p.toString()}` : pathname, { scroll: false });
  };
  const closeDrawer = useCallback(() => setExplain(null), []);
  const data = load.status === "ok" ? load.data : null;
  const a = data?.analysis;
  const cards = a ? buildCards(a) : [];
  const slotLabel = (b: string) => fmtBucket(b, bucket);
  const every = (n: number) => Math.max(1, Math.ceil(n / 14));

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">DORA &amp; delivery metrics</h1>
        <p className="mt-1 text-sm text-slate-500">Deployment frequency, change lead time, change failure rate and recovery time for the repositories you can see. Every figure states how well the data supports it; missing evidence is shown as Unknown, never as zero. These are team-level delivery measures, not scores for people.</p>
      </header>

      <section aria-label="Filters" className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-slate-500">From<br /><input type="date" className={INPUT} value={from} max={to} onChange={(e) => setParam("from", e.target.value)} /></label>
        <label className="text-xs text-slate-500">To<br /><input type="date" className={INPUT} value={to} min={from} onChange={(e) => setParam("to", e.target.value)} /></label>
        <label className="text-xs text-slate-500">Group by<br />
          <select className={SELECT} value={bucket} onChange={(e) => setParam("bucket", e.target.value)}>{BUCKETS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
        </label>
        <label className="text-xs text-slate-500">Repository<br />
          <select className={`${SELECT} max-w-[14rem]`} value={repository} onChange={(e) => setParam("repository", e.target.value)}>
            <option value="">All visible</option>{(data?.options.repositories ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-500">Squad<br />
          <select className={SELECT} value={squad} onChange={(e) => setParam("squad", e.target.value)}>
            <option value="">All</option>{(data?.options.squads ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
            {data?.options.hasUnmapped && <option value="unmapped">No squad (unmapped)</option>}
          </select>
        </label>
        <label className="text-xs text-slate-500">Service<br />
          <select className={`${SELECT} max-w-[12rem]`} value={service} onChange={(e) => setParam("service", e.target.value)}>
            <option value="">All</option>{(data?.options.services ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button type="button" className={BTN} onClick={() => setNonce(nonce + 1)}>Reload</button>
      </section>

      {load.status === "loading" && (
        <div aria-busy="true" aria-live="polite" className="space-y-3">
          <span className="sr-only">Loading delivery metrics…</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-40 animate-pulse rounded-xl bg-slate-100" />)}</div>
          <div className="h-40 animate-pulse rounded-xl bg-slate-100" />
        </div>
      )}
      {load.status === "off" && <div role="status" className={`${CARD} text-sm text-slate-600`}>Delivery metrics are switched off. An administrator can turn them on in Settings.</div>}
      {load.status === "error" && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-sm text-red-700">{load.message} This does not mean nothing was delivered.</p>
          {!problem && <button type="button" className={BTN} onClick={() => setNonce(nonce + 1)}>Try again</button>}
        </div>
      )}

      {data && a && (
        <>
          {data.restricted && <p role="status" className={`${CARD} text-sm text-slate-700`}>You see only the repositories assigned to squads you can fully view. Totals, charts and filters cover those repositories only.</p>}
          {data.repositoryCount === 0 && <p role="status" className={`${CARD} text-sm text-slate-700`}>No repositories are in view, so there is nothing to measure. This is not an all-clear.</p>}
          {!a.hasProduction && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">No environment is configured as production. Deployment metrics are unavailable until an administrator names the production environments in Settings.</p>}
          {a.truncated && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">The row limit was reached for this selection. Older records are missing, so every figure is marked incomplete. Narrow the period or the repositories.</p>}
          <p className="text-xs text-slate-500">Period {fmtDateTime(data.period.from)} to {fmtDateTime(data.period.to)} (end excluded). Data as of {fmtDateTime(a.asOf)}. Buckets are UTC.</p>

          <section aria-label="Headline figures" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((c) => <MetricCard key={c.metric} {...c} onExplain={setExplain} />)}
          </section>

          <section aria-label="Trends" className="space-y-5">
            {a.frequency.value.status === "ok" && (
              <div className={CARD}>
                <BarChart id="c-freq" title={`Deployments per ${bucket}`} description="Production deployments by first success time; hatched bars are buckets cut off by the period edge." unit="Deployments" labelEvery={every(a.frequency.value.value.perBucket.length)}
                  data={a.frequency.value.value.perBucket.map((b) => ({ label: slotLabel(b.bucket), value: b.count, partial: b.partial }))} />
              </div>
            )}
            {a.leadTime.value.status === "ok" && (
              <div className="grid gap-5 md:grid-cols-2">
                <div className={CARD}>
                  <BarChart id="c-hist" title="Lead time distribution" description="Number of changes by lead time range; the median and 90th percentile are in the figures above." unit="Changes"
                    data={a.leadTime.value.value.histogram.map((h) => ({ label: h.label, value: h.count }))} />
                </div>
                <div className={CARD}>
                  <BarChart id="c-lead" title={`Median lead time per ${bucket}`} description="Median lead time of changes by the week of their production deployment; empty buckets have no data." unit="Median hours" labelEvery={every(a.leadTime.value.value.perBucket.length)}
                    data={a.leadTime.value.value.perBucket.map((b) => ({ label: slotLabel(b.bucket), value: b.medianHours === null ? null : Math.round(b.medianHours * 10) / 10, partial: b.partial, text: b.medianHours === null ? undefined : fmtHours(b.medianHours) }))} />
                </div>
              </div>
            )}
            {a.changeFailureRate.value.status === "ok" && (
              <div className={CARD}>
                <BarChart id="c-cfr" title={`Change failure rate per ${bucket}`} description="Share of eligible production deployments that failed; buckets with no eligible deployment have no data." unit="Failure rate" labelEvery={every(a.changeFailureRate.value.value.perBucket.length)}
                  data={a.changeFailureRate.value.value.perBucket.map((b) => ({ label: slotLabel(b.bucket), value: b.rate === null ? null : Math.round(b.rate * 1000) / 10, partial: b.partial, text: b.rate === null ? undefined : fmtPct(b.rate) }))} />
              </div>
            )}
            {a.recovery.value.status === "ok" && (
              <div className={CARD}>
                <BarChart id="c-rec" title={`Median recovery time per ${bucket}`} description="Median time from incident opened to resolved, by the time of the failed deployment; unresolved incidents are not included." unit="Median hours" labelEvery={every(a.recovery.value.value.perBucket.length)}
                  data={a.recovery.value.value.perBucket.map((b) => ({ label: slotLabel(b.bucket), value: b.medianHours === null ? null : Math.round(b.medianHours * 10) / 10, partial: b.partial, text: b.medianHours === null ? undefined : fmtHours(b.medianHours) }))} />
              </div>
            )}
          </section>

          {a.frequency.value.status === "ok" && a.frequency.value.value.byRepository.length > 0 && (
            <section className={`${CARD} space-y-2`} aria-labelledby="by-repo">
              <h2 id="by-repo" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Deployments by repository and service</h2>
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[28rem] text-left text-sm">
                  <caption className="sr-only">Production deployments by repository and service</caption>
                  <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-1 pr-3">Repository</th><th scope="col" className="pr-3">Service</th><th scope="col" className="pr-3 text-right">Deployments</th><th scope="col" className="text-right">Rollbacks flagged</th></tr></thead>
                  <tbody>
                    {a.frequency.value.value.byRepository.map((r) => (
                      <tr key={`${r.repositoryId}-${r.service ?? ""}`} className="border-t border-slate-100"><th scope="row" className="py-1 pr-3 font-medium text-slate-900">{r.repository}</th><td className="pr-3">{r.service ?? "—"}</td><td className="pr-3 text-right tabular-nums">{r.count}</td><td className="text-right tabular-nums">{r.rollbacks}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {a.changeFailureRate.value.status === "ok" && (
            <section className={`${CARD} space-y-3`} aria-labelledby="cfr-h">
              <h2 id="cfr-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Change failure rate breakdown</h2>
              <p className="text-sm text-slate-700">{a.changeFailureRate.value.value.evidenceNote}</p>
              <ul className="text-sm text-slate-700">
                <li>Failed deployment only: <strong className="tabular-nums">{a.changeFailureRate.value.value.byCause.failedDeployment}</strong></li>
                <li>Incident-linked only: <strong className="tabular-nums">{a.changeFailureRate.value.value.byCause.incidentLinked}</strong></li>
                <li>Both: <strong className="tabular-nums">{a.changeFailureRate.value.value.byCause.both}</strong></li>
              </ul>
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[26rem] text-left text-sm">
                  <caption className="sr-only">Change failure rate by repository</caption>
                  <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-1 pr-3">Repository</th><th scope="col" className="pr-3 text-right">Eligible</th><th scope="col" className="pr-3 text-right">Failures</th><th scope="col" className="text-right">Rate</th></tr></thead>
                  <tbody>
                    {a.changeFailureRate.value.value.byRepository.map((r) => (
                      <tr key={r.repositoryId} className="border-t border-slate-100"><th scope="row" className="py-1 pr-3 font-medium text-slate-900">{r.repository}</th><td className="pr-3 text-right tabular-nums">{r.eligible}</td><td className="pr-3 text-right tabular-nums">{r.failures}</td><td className="text-right tabular-nums">{fmtPct(r.rate)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {a.recovery.censored.length > 0 && (
            <section className={`${CARD} space-y-2`} aria-labelledby="cens-h">
              <h2 id="cens-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Unresolved incidents (censored)</h2>
              <p className="text-sm text-slate-700">{a.recovery.censored.length} unresolved, oldest open for {fmtHours(a.recovery.censored[0].openHoursSoFar)} so far. They are not in the median above and are never counted as zero.</p>
              <ul className="text-sm text-slate-700">
                {a.recovery.censored.slice(0, 20).map((c) => <li key={c.incidentId}>{c.title ?? `Incident ${c.incidentId}`}{c.severity ? ` (${c.severity})` : ""}: open {fmtHours(c.openHoursSoFar)} since {fmtDateTime(c.openedAt)}</li>)}
              </ul>
            </section>
          )}

          {data.capabilities.evidence ? <Drilldown query={query} /> : <p className={`${CARD} text-sm text-slate-600`}>Drilling down to individual deployments, changes and incidents needs the evidence permission. Ask an administrator if you need it.</p>}
        </>
      )}
      <DefinitionDrawer metric={explain} onClose={closeDrawer} />
    </div>
  );
}

export default function DoraView() {
  return <Suspense fallback={<div aria-busy="true" className="mx-auto max-w-5xl p-6"><span className="sr-only">Loading…</span><div className="h-40 animate-pulse rounded-xl bg-slate-100" /></div>}><Inner /></Suspense>;
}
