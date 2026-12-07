"use client";

import type { ReactNode } from "react";
import type { ForecastResult } from "@/lib/forecast/engine";
import type { ForecastResponse } from "@/lib/forecast/run";
import { CONFIDENCE_TEXT, fmt, OUTLOOK_TEXT, SCENARIO_LABEL, signed } from "./format";

export const card = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm";
const th = "px-2 py-2 font-medium";
const td = "px-2 py-1.5";

export function Card({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section className={card} aria-labelledby={id}>
      <h2 id={id} className="text-sm font-semibold text-slate-900">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

const BADGE: Record<ForecastResult["confidence"]["level"], string> = {
  high: "border-emerald-300 bg-emerald-50 text-emerald-800",
  medium: "border-sky-300 bg-sky-50 text-sky-800",
  low: "border-amber-300 bg-amber-50 text-amber-900",
  insufficient_data: "border-red-300 bg-red-50 text-red-800",
};

export function ConfidenceBadge({ level }: { level: ForecastResult["confidence"]["level"] }) {
  return <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BADGE[level]}`}>{CONFIDENCE_TEXT[level]}</span>;
}

/** Excluded-sprints list, shown with the insufficient-data state and in the history section. */
export function ExcludedList({ result }: { result: ForecastResult }) {
  if (result.sample.excluded.length === 0) return null;
  return (
    <div className="mt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Past sprints left out of the sample</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-700">
        {result.sample.excluded.map((e) => <li key={e.id}><span className="font-medium">{e.name}</span>: {e.reason}</li>)}
      </ul>
    </div>
  );
}

export function InsufficientData({ result, label }: { result: ForecastResult; label: string }) {
  return (
    <section className="rounded-xl border-2 border-red-300 bg-red-50 p-4" aria-labelledby={`insuf-${label}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`insuf-${label}`} className="text-base font-semibold text-red-900">{label}: there is not enough data to forecast</h2>
        <ConfidenceBadge level="insufficient_data" />
      </div>
      <p className="mt-1 text-sm text-red-900">No capacity or outlook numbers are shown, because any number here would be a guess presented as a forecast.</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-red-900">
        {result.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      <ExcludedList result={result} />
    </section>
  );
}

export function Headline({ result }: { result: ForecastResult }) {
  return (
    <section className={card} aria-labelledby="fc-headline">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Baseline outlook (story points)</p>
          <h2 id="fc-headline" className="mt-1 text-xl font-semibold text-slate-900">{result.outlook ? OUTLOOK_TEXT[result.outlook] : "No outlook"}</h2>
        </div>
        <ConfidenceBadge level={result.confidence.level} />
      </div>
      <p className="mt-2 text-sm text-slate-600">
        The three scenarios are the <b>lowest, median and highest rates actually observed</b> in past sprints with complete data. They are not statistical intervals: there are no confidence intervals here, and the real result can fall outside them.
      </p>
      {result.confidence.score !== null && <p className="mt-2 text-sm text-slate-700">Confidence score {result.confidence.score} of {result.confidence.maxScore}.</p>}
      <table className="mt-2 w-full text-left text-sm">
        <caption className="sr-only">Confidence factors</caption>
        <thead className="text-xs uppercase text-slate-500">
          <tr><th scope="col" className={th}>Factor</th><th scope="col" className={`${th} text-right`}>Points</th><th scope="col" className={th}>Note</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {result.confidence.factors.map((f) => (
            <tr key={f.name}><th scope="row" className={`${td} text-left font-medium text-slate-900`}>{f.name}</th><td className={`${td} text-right tabular-nums`}>{f.points} / {f.max}</td><td className={`${td} text-slate-600`}>{f.note}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function CapacityChart({ result }: { result: ForecastResult }) {
  const sc = result.scenarios;
  if (!sc) return null;
  const demand = result.demand.points ?? 0;
  const max = Math.max(1, demand, ...sc.map((s) => s.completablePoints)) * 1.15;
  const W = 480, H = 220, L = 44, B = 28, T = 12, R = 12;
  const plotH = H - B - T;
  const y = (v: number) => T + plotH - (v / max) * plotH;
  const slot = (W - L - R) / sc.length;
  const bw = slot * 0.55;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(max * t));
  const fills = { low: "#94a3b8", typical: "#0f766e", high: "#475569" } as const;
  return (
    <Card title="Capacity versus demand" id="fc-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-xl" role="img" aria-label={`Bar chart in story points. Demand is ${fmt(demand)}. Expected completable points: ${sc.map((s) => `${s.name} ${fmt(s.completablePoints)}`).join(", ")}.`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e2e8f0" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="10" fill="#64748b">{t}</text>
          </g>
        ))}
        {sc.map((s, i) => {
          const x = L + slot * i + (slot - bw) / 2;
          return (
            <g key={s.name}>
              <rect x={x} y={y(s.completablePoints)} width={bw} height={Math.max(0, y(0) - y(s.completablePoints))} fill={fills[s.name]} />
              <text x={x + bw / 2} y={y(s.completablePoints) - 4} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0f172a">{fmt(s.completablePoints)}</text>
              <text x={x + bw / 2} y={H - 10} textAnchor="middle" fontSize="11" fill="#334155">{s.name}</text>
            </g>
          );
        })}
        <line x1={L} x2={W - R} y1={y(demand)} y2={y(demand)} stroke="#b91c1c" strokeWidth="2" strokeDasharray="6 4" />
        <text x={W - R} y={y(demand) - 5} textAnchor="end" fontSize="11" fontWeight="600" fill="#b91c1c">Demand {fmt(demand)}</text>
        <text x={4} y={10} fontSize="10" fill="#64748b">story points</text>
      </svg>
      <p className="mt-1 text-xs text-slate-500">Bars: expected completable story points at the lowest, median and highest observed rate. Dashed line: planned demand. Units are story points, not hours or days.</p>
      <table className="mt-2 w-full text-left text-sm">
        <caption className="sr-only">Expected capacity against demand, in story points</caption>
        <thead className="text-xs uppercase text-slate-500">
          <tr><th scope="col" className={th}>Scenario</th><th scope="col" className={`${th} text-right`}>Observed rate (story points per delivery hour)</th><th scope="col" className={`${th} text-right`}>Completable (story points)</th><th scope="col" className={`${th} text-right`}>Demand (story points)</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {sc.map((s) => <tr key={s.name}><th scope="row" className={`${td} text-left font-medium`}>{SCENARIO_LABEL[s.name]}</th><td className={`${td} text-right tabular-nums`}>{s.rate}</td><td className={`${td} text-right tabular-nums`}>{fmt(s.completablePoints)}</td><td className={`${td} text-right tabular-nums`}>{fmt(demand)}</td></tr>)}
        </tbody>
      </table>
    </Card>
  );
}

export function Timeline({ result, target }: { result: ForecastResult; target: ForecastResponse["target"] }) {
  const sc = result.scenarios;
  if (!sc) return null;
  const rw = result.riskWindow;
  const reached = (d: string | null) => d ?? "Not reached within the period";
  return (
    <Card title="Forecast timeline" id="fc-timeline">
      {target && <p className="text-sm text-slate-700">Target period <b>{target.start}</b> to <b>{target.end}</b>{target.sprint ? ` (${target.sprint.name}, ${target.sprint.state})` : " (custom period)"}.</p>}
      {rw ? (
        <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">Risk window: {rw.from === null && rw.to === null ? "not reached within the period" : `${rw.from ?? "not reached within the period"} to ${rw.to ?? "not reached within the period"}`}</p>
          <p className="mt-0.5">{rw.note}</p>
          <p className="mt-0.5 text-xs">From the typical-rate projection to the lowest-rate projection.</p>
        </div>
      ) : (
        <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">No risk window: demand fits even the lowest observed rate.</p>
      )}
      <table className="mt-2 w-full text-left text-sm">
        <caption className="sr-only">Week in which each scenario reaches the planned demand</caption>
        <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className={th}>Scenario</th><th scope="col" className={th}>Demand reached by (end of week)</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {sc.map((s) => <tr key={s.name}><th scope="row" className={`${td} text-left font-medium`}>{SCENARIO_LABEL[s.name]}</th><td className={td}>{reached(s.reachedBy)}</td></tr>)}
        </tbody>
      </table>
    </Card>
  );
}

export function GapCard({ result }: { result: ForecastResult }) {
  const sc = result.scenarios;
  if (!sc) return null;
  return (
    <Card title="Expected capacity gap" id="fc-gap">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Surplus or shortfall in story points per scenario</caption>
        <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className={th}>Scenario</th><th scope="col" className={`${th} text-right`}>Surplus (+) or shortfall (-), story points</th><th scope="col" className={th}>Reading</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {sc.map((s) => (
            <tr key={s.name}>
              <th scope="row" className={`${td} text-left font-medium`}>{SCENARIO_LABEL[s.name]}</th>
              <td className={`${td} text-right font-semibold tabular-nums`}>{signed(s.surplusPoints)}</td>
              <td className={td}>{s.surplusPoints >= 0 ? "Surplus" : "Shortfall"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.capacityGapHours !== null && <p className="mt-2 text-sm text-slate-700">Gap in hours (demand planned in hours): <b className="tabular-nums">{signed(result.capacityGapHours)}</b> h</p>}
    </Card>
  );
}

const TREND: Record<"above" | "below" | "in_line", string> = { above: "Above typical committed scope", in_line: "In line with typical committed scope", below: "Below typical committed scope" };

export function Risks({ result }: { result: ForecastResult }) {
  const c = result.capacity;
  return (
    <Card title="Risk indicators" id="fc-risks">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-slate-500">Demand trend</dt>
          <dd className="font-medium text-slate-900">{result.demand.trend ? TREND[result.demand.trend] : "Unknown"}</dd>
          <dd className="text-xs text-slate-500">Planned {fmt(result.demand.points)} story points; typical committed {fmt(result.demand.typicalCommittedPoints)}.</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Capacity versus history</dt>
          <dd className="font-medium text-slate-900">{c.vsHistoryPct === null ? "Unknown" : `${signed(c.vsHistoryPct)}% ${c.vsHistoryPct < 0 ? "below" : "above"} typical past sprint`}</dd>
          <dd className="text-xs text-slate-500">{fmt(c.deliveryHours)} delivery hours now; typical past sprint {fmt(c.typicalHistoricHours)}.</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Capacity completeness</dt>
          <dd className="font-medium text-slate-900">{c.complete ? "Fully known" : "Incomplete: some capacity is unknown"}</dd>
          {!c.complete && <dd className="text-xs text-amber-800">Warning: unknown capacity makes the figure a lower bound, so no forecast is made.</dd>}
        </div>
        <div>
          <dt className="text-xs text-slate-500">Expected carry-over (story points)</dt>
          {result.carryOver ? (
            <>
              <dd className="font-medium tabular-nums text-slate-900">{fmt(result.carryOver.lowPoints)} to {fmt(result.carryOver.highPoints)} (typical {fmt(result.carryOver.typicalPoints)})</dd>
              <dd className="text-xs text-slate-500">{result.carryOver.basis}</dd>
            </>
          ) : <dd className="font-medium text-slate-900">Unknown (too few sprints with carry-over data)</dd>}
        </div>
      </dl>
    </Card>
  );
}

export function Assumptions({ result }: { result: ForecastResult }) {
  return (
    <Card title="Assumptions and method" id="fc-assume">
      <p className="text-sm text-slate-700"><b>{result.method.name}.</b> {result.method.description}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">{result.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
    </Card>
  );
}

export function History({ f }: { f: ForecastResponse }) {
  const excluded = f.baseline?.sample.excluded ?? [];
  const reason = new Map(excluded.map((e) => [e.id, e.reason]));
  if (f.history.length === 0) return <Card title="Historical comparison" id="fc-history"><p className="text-sm text-slate-600">No closed sprints are available for this squad.</p></Card>;
  return (
    <Card title="Historical comparison" id="fc-history">
      <div className="relative overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Past sprints used as the forecast sample, in story points</caption>
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th scope="col" className={th}>Sprint</th><th scope="col" className={th}>Ended</th>
              <th scope="col" className={`${th} text-right`}>Committed (story points)</th><th scope="col" className={`${th} text-right`}>Delivered (story points)</th>
              <th scope="col" className={`${th} text-right`}>Delivery hours</th><th scope="col" className={th}>Capacity complete</th><th scope="col" className={th}>Evidence</th><th scope="col" className={th}>In sample</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {f.history.map((h) => (
              <tr key={h.id}>
                <th scope="row" className={`${td} text-left font-medium text-slate-900`}>{h.name}</th>
                <td className={td}>{h.endDate}</td>
                <td className={`${td} text-right tabular-nums`}>{fmt(h.committedPoints)}</td>
                <td className={`${td} text-right tabular-nums`}>{fmt(h.deliveredPoints)}</td>
                <td className={`${td} text-right tabular-nums`}>{h.deliveryHours === null ? "Unknown" : fmt(h.deliveryHours)}</td>
                <td className={td}>{h.capacityComplete ? "Yes" : "No"}</td>
                <td className={`${td} capitalize`}>{h.evidence}</td>
                <td className={td}>{f.baseline === null ? "n/a" : reason.has(h.id) ? `Excluded: ${reason.get(h.id)}` : "Yes"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** One row of the baseline-versus-scenario comparison. */
type Row = { label: string; a: string; b: string; delta: string };
const diff = (a: number | null | undefined, b: number | null | undefined): string => (a == null || b == null ? "n/a" : signed(Math.round((b - a) * 100) / 100));

export function Comparison({ base, scen }: { base: ForecastResult | null; scen: (ForecastResult & { notes: string[] }) | null }) {
  if (!scen) return null;
  const pick = (r: ForecastResult | null, n: "low" | "typical" | "high") => r?.scenarios?.find((s) => s.name === n) ?? null;
  const rows: Row[] = [
    { label: "Outlook", a: base?.outlook ? OUTLOOK_TEXT[base.outlook] : "No outlook", b: scen.outlook ? OUTLOOK_TEXT[scen.outlook] : "No outlook", delta: "" },
    { label: "Confidence", a: base ? CONFIDENCE_TEXT[base.confidence.level] : "n/a", b: CONFIDENCE_TEXT[scen.confidence.level], delta: "" },
    { label: "Demand (story points)", a: fmt(base?.demand.points), b: fmt(scen.demand.points), delta: diff(base?.demand.points, scen.demand.points) },
    { label: "Delivery hours", a: fmt(base?.capacity.deliveryHours), b: fmt(scen.capacity.deliveryHours), delta: diff(base?.capacity.deliveryHours, scen.capacity.deliveryHours) },
  ];
  for (const n of ["low", "typical", "high"] as const) {
    const x = pick(base, n), y = pick(scen, n);
    rows.push({ label: `Completable, ${n} (story points)`, a: fmt(x?.completablePoints), b: fmt(y?.completablePoints), delta: diff(x?.completablePoints, y?.completablePoints) });
  }
  for (const n of ["low", "typical", "high"] as const) {
    const x = pick(base, n), y = pick(scen, n);
    rows.push({ label: `Surplus (+) / shortfall (-), ${n} (story points)`, a: signed(x?.surplusPoints), b: signed(y?.surplusPoints), delta: diff(x?.surplusPoints, y?.surplusPoints) });
  }
  rows.push({ label: "Typical carry-over (story points)", a: fmt(base?.carryOver?.typicalPoints), b: fmt(scen.carryOver?.typicalPoints), delta: diff(base?.carryOver?.typicalPoints, scen.carryOver?.typicalPoints) });
  return (
    <section className="rounded-xl border-2 border-dashed border-sky-400 bg-sky-50/40 p-4" aria-labelledby="fc-compare">
      <h2 id="fc-compare" className="text-sm font-semibold text-slate-900">Baseline versus hypothetical scenario</h2>
      <p className="mt-1 text-xs text-slate-600">Everything in the scenario column is hypothetical. Scenarios change nothing in your planning records.</p>
      {scen.status === "insufficient_data" && (
        <div className="mt-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          <p className="font-semibold">The scenario has insufficient data, so it shows no forecast.</p>
          <ul className="list-disc pl-5">{scen.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      )}
      <div className="relative mt-2 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Baseline and hypothetical scenario side by side</caption>
          <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className={th}>Measure</th><th scope="col" className={th}>Baseline</th><th scope="col" className={th}>Scenario (hypothetical)</th><th scope="col" className={`${th} text-right`}>Change</th></tr></thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((r) => <tr key={r.label}><th scope="row" className={`${td} text-left font-medium text-slate-900`}>{r.label}</th><td className={`${td} tabular-nums`}>{r.a}</td><td className={`${td} tabular-nums`}>{r.b}</td><td className={`${td} text-right tabular-nums`}>{r.delta}</td></tr>)}
          </tbody>
        </table>
      </div>
      {scen.notes.length > 0 && (
        <div className="mt-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">What was assumed (hypothetical)</h3>
          <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">{scen.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
