"use client";

import { CARD, EVIDENCE_LABEL, STATUS_TONE, VERDICT_LABEL, VERDICT_STYLE, isNotAssessed, statusWord, type QualityFactor, type Selected } from "./shared";
import { DISCLAIMER } from "@/lib/quality/release/readiness";

// The extended readiness: every factor with its status, detail, evidence class and whether it is required. The verdict is advisory; nothing here
// approves or rejects a release.

export function FactorRow({ f }: { f: QualityFactor }) {
  const na = isNotAssessed(f);
  return (
    <tr className="border-t border-slate-100 align-top">
      <th scope="row" className="py-2 pr-3 text-left font-medium text-slate-900">{f.label}</th>
      <td className="pr-3"><span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${na ? STATUS_TONE.unknown : STATUS_TONE[f.status]}`}>{statusWord(f)}</span></td>
      <td className="pr-3 text-slate-700">{f.detail}</td>
      <td className="pr-3 whitespace-nowrap text-xs text-slate-600">{EVIDENCE_LABEL[f.evidence] ?? f.evidence}</td>
      <td className="whitespace-nowrap text-xs"><span className={`rounded-full border px-2 py-0.5 ${f.required ? "border-slate-300 bg-white text-slate-700" : "border-dashed border-slate-400 bg-slate-50 text-slate-600"}`}>{f.required ? "Required" : "Not required"}</span></td>
    </tr>
  );
}

export default function ReadinessPanel({ data }: { data: Selected }) {
  const r = data.readiness;
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="ready-h">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="ready-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Release readiness</h2>
        <span role="status" className={`rounded-full border px-3 py-1 text-sm font-semibold ${VERDICT_STYLE[r.verdict]}`}>{VERDICT_LABEL[r.verdict]}</span>
        {r.baseVerdict !== r.verdict && <span className="text-xs text-slate-500">The six standard factors alone give: {VERDICT_LABEL[r.baseVerdict]}.</span>}
      </div>
      <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">{DISCLAIMER} It only says whether the captured evidence argues against the release; Ready does not mean approved.</p>
      {data.visibilityNote && <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{data.visibilityNote} Data completeness is Unknown.</p>}
      {r.reasons.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Why this verdict</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-700">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <caption className="sr-only">Readiness factors with status, detail, evidence class and whether each is required</caption>
          <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-2 pr-3">Factor</th><th scope="col" className="pr-3">Status</th><th scope="col" className="pr-3">Detail</th><th scope="col" className="pr-3">Evidence</th><th scope="col">Required</th></tr></thead>
          <tbody>{r.factors.map((f) => <FactorRow key={f.id} f={f} />)}</tbody>
        </table>
      </div>
      {r.notAssessed.length > 0 && <p className="text-xs text-slate-600">{r.notAssessed.length} factor(s) are not assessed because no data source exists. They are shown for completeness and do not hold the verdict at Unknown; a warning or failure from them would still count.</p>}
      <details className="text-xs text-slate-600"><summary className="cursor-pointer font-medium text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">How the verdict is decided</summary><p className="mt-1">{r.policy}</p></details>
      <nav aria-label="Related pages" className="flex flex-wrap gap-3 text-sm">
        <a href={data.links.phase3} className="text-blue-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Release analytics page</a>
        {data.links.report ? <a href={data.links.report} className="text-blue-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Test Completion Report</a> : <span className="text-slate-500">No Test Completion Report is visible for this release.</span>}
        <a href={data.links.coverage} className="text-blue-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Test coverage</a>
      </nav>
    </section>
  );
}
