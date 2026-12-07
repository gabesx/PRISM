import { DURATIONS, STAGES } from "@/lib/delivery/flow/link";
import {
  CARD, DURATION_LABEL, EVIDENCE_LABEL, excludedText, fmtDateTime, fmtHours, fmtPct, fmtYmd, STAGE_LABEL, STATUS_TONE, STATUS_WORD, trendSummary, unavailableMessages, type Payload,
} from "./shared";

// Presentational sections of the Reliability page. They render what the API returned and never fill a gap: Unknown stays Unknown, with its reason.

const H2 = "text-sm font-semibold uppercase tracking-wide text-slate-500";
const TH = "py-2 pr-3 text-xs uppercase tracking-wide text-slate-500";

export function UnavailableBanners({ data }: { data: Payload }) {
  const msgs = unavailableMessages(data);
  if (msgs.length === 0) return null;
  return (
    <div className="space-y-2" aria-label="Unavailable data">
      {msgs.map((m) => <p key={m} role="status" className="rounded-lg border border-dashed border-slate-400 bg-slate-100 px-3 py-2 text-sm text-slate-800">{m}</p>)}
    </div>
  );
}

export function FlowSection({ data }: { data: Payload }) {
  const o = data.flow.overall;
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="flow-h">
      <div>
        <h2 id="flow-h" className={H2}>Delivery flow</h2>
        <p className="mt-1 text-sm text-slate-600">{data.flow.cohort}: {o.changes} change{o.changes === 1 ? "" : "s"}. A stage appears only where evidence links it; a gap is shown as missing, disconnected or unavailable, never filled in. Merge time is never used as deployment time.</p>
        {data.flow.truncated && <p role="status" className="mt-1 text-xs text-amber-800">The period holds more pull requests than can be linked in one request; these figures cover the newest ones only.</p>}
      </div>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <caption className="sr-only">Number of changes by flow stage and evidence status</caption>
          <thead><tr><th scope="col" className={TH}>Stage</th>{(["present", "missing", "disconnected", "unavailable"] as const).map((s) => <th key={s} scope="col" className={`${TH} text-right`}>{STATUS_WORD[s]}</th>)}</tr></thead>
          <tbody>
            {STAGES.map((st) => (
              <tr key={st} className="border-t border-slate-100">
                <th scope="row" className="py-1.5 pr-3 font-medium text-slate-900">{STAGE_LABEL[st]}</th>
                {(["present", "missing", "disconnected", "unavailable"] as const).map((s) => <td key={s} className={`px-2 text-right tabular-nums ${o.stages[st][s] && s !== "present" ? `rounded border ${STATUS_TONE[s]}` : ""}`}>{o.stages[st][s]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Lead-time breakdown</h3>
        <p className="text-xs text-slate-500">Stage durations per change. A duration is Unknown when evidence for either end is missing; those changes are excluded and counted, not treated as zero.</p>
        <div className="relative mt-2 overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <caption className="sr-only">Lead-time breakdown: median, 90th percentile, sample size and exclusions per stage duration</caption>
            <thead><tr><th scope="col" className={TH}>Duration</th><th scope="col" className={`${TH} text-right`}>Median</th><th scope="col" className={`${TH} text-right`}>p90</th><th scope="col" className={`${TH} text-right`}>n</th><th scope="col" className={TH}>Excluded (reason)</th></tr></thead>
            <tbody>
              {DURATIONS.map((d) => {
                const s = data.leadTime[d];
                return (
                  <tr key={d} className="border-t border-slate-100 align-top">
                    <th scope="row" className="py-1.5 pr-3 font-medium text-slate-900">{DURATION_LABEL[d]}</th>
                    <td className="px-2 text-right tabular-nums">{s.median === null ? "Unknown" : fmtHours(s.median)}</td>
                    <td className="px-2 text-right tabular-nums">{s.p90 === null ? "Unknown" : fmtHours(s.p90)}</td>
                    <td className="px-2 text-right tabular-nums">{s.n}</td>
                    <td className="pl-2 text-xs text-slate-600">{s.excludedTotal} ({excludedText(s.excluded)}){s.reason ? <span className="block text-slate-500">{s.reason}</span> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {data.flow.byRepository.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <caption className="sr-only">Changes and median merge to production time per repository</caption>
            <thead><tr><th scope="col" className={TH}>Repository</th><th scope="col" className={`${TH} text-right`}>Changes</th><th scope="col" className={`${TH} text-right`}>With production deployment</th><th scope="col" className={`${TH} text-right`}>Median merge to production</th></tr></thead>
            <tbody>
              {data.flow.byRepository.map((r) => (
                <tr key={r.repositoryId} className="border-t border-slate-100">
                  <th scope="row" className="py-1.5 pr-3 font-medium text-slate-900">{r.repository}</th>
                  <td className="px-2 text-right tabular-nums">{r.aggregate.changes}</td>
                  <td className="px-2 text-right tabular-nums">{r.aggregate.stages.deployment.present}</td>
                  <td className="px-2 text-right tabular-nums">{fmtHours(r.aggregate.leadTime.mergeToProduction.median)} <span className="text-xs text-slate-500">(n={r.aggregate.leadTime.mergeToProduction.n})</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A weekly bar chart with a text alternative and a table of the same numbers; Unknown weeks are drawn as hatched boxes labelled Unknown. */
export function TrendChart({ data, metric }: { data: Payload; metric: "cfr" | "recovery" }) {
  const label = metric === "cfr" ? "Change failure rate by week" : "Median recovery time by week";
  const val = (i: number) => {
    const m = data.trends[i][metric];
    return m.status === "ok" ? (metric === "cfr" ? (m as { value: { ratePct: number } }).value.ratePct : (m as { value: { medianHours: number } }).value.medianHours) : null;
  };
  const max = Math.max(1, ...data.trends.map((_, i) => val(i) ?? 0));
  return (
    <figure className="space-y-2">
      <figcaption className="text-sm font-semibold text-slate-900">{label}</figcaption>
      <div className="relative overflow-x-auto"><div role="img" aria-label={`${label}. ${trendSummary(data.trends, metric)}`} className="flex h-28 min-w-full items-end gap-1.5">
        {data.trends.map((t, i) => {
          const v = val(i);
          return v === null ? (
            <div key={t.weekStart} aria-hidden="true" className="flex h-full min-w-6 flex-1 items-end"><div className="flex h-8 w-full items-center justify-center rounded border border-dashed border-slate-400 bg-slate-100 text-[10px] text-slate-600">Unknown</div></div>
          ) : (
            <div key={t.weekStart} aria-hidden="true" className="flex h-full min-w-6 flex-1 items-end"><div className="w-full rounded-t bg-blue-700" style={{ height: `${Math.max(4, (v / max) * 100)}%` }} title={`${t.weekStart}: ${metric === "cfr" ? fmtPct(v) : fmtHours(v)}`} /></div>
          );
        })}
      </div></div>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[22rem] text-left text-xs">
          <caption className="sr-only">{label}, one row per week</caption>
          <thead><tr><th scope="col" className={TH}>Week of</th><th scope="col" className={TH}>Value</th><th scope="col" className={TH}>Detail</th></tr></thead>
          <tbody>
            {data.trends.map((t) => {
              const m = t[metric];
              return (
                <tr key={t.weekStart} className="border-t border-slate-100">
                  <th scope="row" className="py-1 pr-3 font-normal text-slate-700">{t.weekStart}</th>
                  {m.status === "ok" ? (
                    <><td className="pr-3 font-medium tabular-nums">{metric === "cfr" ? fmtPct((m as { value: { ratePct: number } }).value.ratePct) : fmtHours((m as { value: { medianHours: number } }).value.medianHours)}</td>
                    <td className="text-slate-600">{metric === "cfr" ? `${(m as { value: { failed: number; total: number } }).value.failed} of ${(m as { value: { total: number } }).value.total} deployments` : `${(m as { value: { resolved: number } }).value.resolved} resolved, ${(m as { value: { censored: number } }).value.censored} unresolved`}</td></>
                  ) : (
                    <><td className="pr-3 font-medium text-slate-600">Unknown</td><td className="text-slate-600">{m.reason}</td></>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

export function TimelineSection({ data }: { data: Payload }) {
  const s = data.deployments.summary;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="dep-h">
      <h2 id="dep-h" className={H2}>Production deployments</h2>
      {!data.environments.productionConfigured ? (
        <p role="status" className="rounded-lg border border-dashed border-slate-400 bg-slate-100 px-3 py-2 text-sm text-slate-800">No production environment is configured, so no deployment is counted as a production deployment. An administrator can name production environments in Delivery settings.</p>
      ) : (
        <>
          <p className="text-sm text-slate-600">{s.production} production deployment{s.production === 1 ? "" : "s"}: {s.success} succeeded without a linked incident, {s.failed} failed or have a qualifying incident link, {s.noTerminalStatus} have no terminal status yet. Excluded: {s.excluded.nonProduction} non-production, {s.excluded.unclassified} in unclassified environments.{s.truncated ? " Only the newest are listed." : ""}</p>
          {data.evidenceHidden ? <p className="text-sm text-slate-500">Individual deployments need the evidence permission.</p> : data.deployments.rows.length === 0 ? <p className="text-sm text-slate-600">No production deployments in this period.</p> : (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <caption className="sr-only">Production deployments in the period, newest first</caption>
                <thead><tr><th scope="col" className={TH}>Created</th><th scope="col" className={TH}>Repository</th><th scope="col" className={TH}>Environment</th><th scope="col" className={TH}>Commit</th><th scope="col" className={TH}>Status</th><th scope="col" className={TH}>Incidents</th></tr></thead>
                <tbody>
                  {data.deployments.rows.map((d) => (
                    <tr key={d.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 whitespace-nowrap">{fmtDateTime(d.createdAt)}</td><td className="pr-3">{d.repository}</td><td className="pr-3">{d.environment}</td><td className="pr-3 font-mono text-xs">{d.sha}</td>
                      <td className="pr-3">{d.terminal ?? d.latestStatus ?? "No status"}{d.rollbackOf ? " (rollback)" : ""}</td>
                      <td>{d.qualifyingIncidents} qualifying{d.candidateIncidents ? `, ${d.candidateIncidents} candidate (not counted)` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-xs text-slate-500">Showing {data.deployments.rows.length} of {data.deployments.total} (page {data.deployments.page}).</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function IncidentSection({ data }: { data: Payload }) {
  const r = data.recovery;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="inc-h">
      <h2 id="inc-h" className={H2}>Incidents and recovery</h2>
      {data.incidents.coverageMissing && <p role="status" className="rounded-lg border border-dashed border-slate-400 bg-slate-100 px-3 py-2 text-sm text-slate-800">{data.incidents.coverageMissing}</p>}
      <p className="text-sm text-slate-600">Recovery: {r.resolved} resolved{r.medianHours !== null ? `, median ${fmtHours(r.medianHours)}${r.p90Hours !== null ? `, p90 ${fmtHours(r.p90Hours)}` : ""}` : ""}; {r.censored} unresolved (censored: not counted as zero). {r.unknownReason ? `Recovery time is Unknown: ${r.unknownReason}` : ""}</p>
      {data.evidenceHidden ? <p className="text-sm text-slate-500">Individual incidents need the evidence permission.</p> : data.incidents.rows.length === 0 ? <p className="text-sm text-slate-600">No incidents in this period.</p> : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <caption className="sr-only">Incidents opened in the period with their deployment associations and recovery time</caption>
            <thead><tr><th scope="col" className={TH}>Incident</th><th scope="col" className={TH}>Opened</th><th scope="col" className={TH}>Recovery</th><th scope="col" className={TH}>Associated deployments</th></tr></thead>
            <tbody>
              {data.incidents.rows.map((i) => (
                <tr key={i.id} className="border-t border-slate-100 align-top">
                  <th scope="row" className="py-1.5 pr-3 font-medium text-slate-900">{i.title ?? i.ref}<span className="block text-xs font-normal text-slate-500">{i.ref}{i.severity ? ` · ${i.severity}` : ""}</span></th>
                  <td className="pr-3 whitespace-nowrap">{fmtDateTime(i.openedAt)}</td>
                  <td className="pr-3">{i.censored ? "Unresolved (censored)" : fmtHours(i.recoveryHours)}</td>
                  <td>{i.links.length === 0 ? <span className="text-slate-500">No deployment linked</span> : <ul className="space-y-0.5">{i.links.map((l) => <li key={l.deploymentId} className="text-xs">#{l.deploymentId} {l.repository}: <strong>{l.qualifying ? "Qualifying" : "Candidate (time window, not counted)"}</strong> · {l.evidence.replace(/_/g, " ")}</li>)}</ul>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-slate-500">Showing {data.incidents.rows.length} of {data.incidents.total}. A time-window candidate only says an incident opened near a deployment; it is never counted as caused by it.</p>
        </div>
      )}
    </section>
  );
}

export function FreshnessSection({ data }: { data: Payload }) {
  return (
    <section className={`${CARD} space-y-2`} aria-labelledby="fresh-h">
      <h2 id="fresh-h" className={H2}>Source freshness</h2>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="sr-only">Coverage and last successful fetch per dataset across the repositories you can see</caption>
          <thead><tr><th scope="col" className={TH}>Dataset</th><th scope="col" className={`${TH} text-right`}>Repositories</th><th scope="col" className={`${TH} text-right`}>Complete</th><th scope="col" className={`${TH} text-right`}>Partial</th><th scope="col" className={`${TH} text-right`}>Failed / unavailable</th><th scope="col" className={`${TH} text-right`}>Never fetched</th><th scope="col" className={TH}>Oldest last success</th></tr></thead>
          <tbody>
            {data.freshness.map((f) => (
              <tr key={f.dataset} className="border-t border-slate-100">
                <th scope="row" className="py-1.5 pr-3 font-medium text-slate-900">{f.dataset.replace("_", " ")}</th>
                <td className="px-2 text-right tabular-nums">{f.repositories}</td><td className="px-2 text-right tabular-nums">{f.complete}</td><td className="px-2 text-right tabular-nums">{f.partial}</td>
                <td className="px-2 text-right tabular-nums">{f.failed + f.unavailable}</td><td className={`px-2 text-right tabular-nums ${f.none ? "font-semibold text-amber-800" : ""}`}>{f.none}</td>
                <td className="pl-2">{f.oldestSuccessAt ? fmtYmd(f.oldestSuccessAt) : "Never"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">Missing coverage means Unknown, not &ldquo;nothing happened&rdquo;. Evidence classes: {Object.values(EVIDENCE_LABEL).join(", ")}.</p>
    </section>
  );
}
