"use client";

import { CARD, fmtCount, fmtPct, fmtYmd, TREND_LABEL, trendText, type Selected, type Trend } from "./shared";

// Release comparison and trends. A trend is never drawn through releases that cannot be compared without its limitation text beside it, and releases
// are never ranked.

function TrendBlock({ t }: { t: Trend }) {
  const meta = TREND_LABEL[t.metric];
  const values = t.points.map((p) => p.value).filter((v): v is number => v !== null);
  const max = Math.max(1, ...values);
  const W = 360, H = 70, step = t.points.length > 1 ? W / (t.points.length - 1) : 0;
  const y = (v: number) => H - 8 - ((meta.pct ? v : v / max) * (H - 16));
  const segs: string[] = [];
  t.points.forEach((p, i) => {
    const prev = t.points[i - 1];
    if (p.value === null || !prev || prev.value === null || p.comparableToPrevious !== true) return;
    segs.push(`M${(i - 1) * step},${y(prev.value)} L${i * step},${y(p.value)}`);
  });
  return (
    <figure className="space-y-1">
      <figcaption className="text-sm font-medium text-slate-900">{meta.label}</figcaption>
      <svg role="img" aria-label={`${meta.label} across releases. ${trendText(t, meta.pct)}`} viewBox={`0 0 ${W} ${H}`} className="h-[70px] w-full max-w-md overflow-visible">
        <line x1="0" x2={W} y1={H - 8} y2={H - 8} stroke="currentColor" className="text-slate-200" />
        {segs.map((d) => <path key={d} d={d} fill="none" stroke="currentColor" strokeWidth="2" className="text-blue-700" />)}
        {t.points.map((p, i) => p.value === null
          ? <text key={p.releaseId} x={i * step} y={H - 12} textAnchor="middle" fontSize="10" className="fill-slate-500">?</text>
          : <circle key={p.releaseId} cx={i * step} cy={y(p.value)} r="3.5" className={p.comparableToPrevious === false ? "fill-white stroke-amber-600" : "fill-blue-700 stroke-blue-700"} strokeWidth="2" />)}
      </svg>
      {t.limitation && <p role="note" className="text-xs text-amber-900"><strong>Limitation:</strong> {t.limitation}</p>}
      <details className="text-xs text-slate-600"><summary className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Values as text</summary><p className="mt-1">{trendText(t, meta.pct)}</p></details>
    </figure>
  );
}

export default function ComparisonPanel({ data }: { data: Selected }) {
  const c = data.comparison;
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="cmp-h">
      <div>
        <h2 id="cmp-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Quality trend and release comparison</h2>
        <p className="mt-1 text-sm text-slate-600">The most recent releases of this project that you can see (at most 12), oldest first. Coverage comes from a saved snapshot where one exists, otherwise from the current evidence. {c.note}</p>
      </div>
      {c.limitation && <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Limitation:</strong> {c.limitation}</p>}
      {!data.includesSelected && <p className="text-xs text-slate-600">The selected release is older than the 12 most recent, so it is not in this comparison.</p>}
      {c.rows.length === 0 ? <p role="status" className="text-sm text-slate-600">There are no releases to compare for this project in your view.</p> : (
        <>
          <div className="grid gap-4 md:grid-cols-2">{data.trends.map((t) => <TrendBlock key={t.metric} t={t} />)}</div>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <caption className="sr-only">Release comparison: scope, coverage, regression completion, defects, escapes, classification and readiness history. Rows that cannot be compared say why.</caption>
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr><th scope="col" className="py-2 pr-3">Release</th><th scope="col" className="pr-3">Issues</th><th scope="col" className="pr-3">Design</th><th scope="col" className="pr-3">Execution</th><th scope="col" className="pr-3">Regression</th><th scope="col" className="pr-3">Defects</th><th scope="col" className="pr-3">Escapes</th><th scope="col" className="pr-3">Classified</th><th scope="col" className="pr-3">Saved verdicts</th><th scope="col">Comparable</th></tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.releaseId} className={`border-t border-slate-100 align-top ${r.releaseId === data.version.versionId ? "bg-blue-50/40" : ""}`}>
                    <th scope="row" className="py-2 pr-3 text-left font-medium text-slate-900">{r.name}<span className="block text-xs font-normal text-slate-500">{fmtYmd(r.date)}{r.released ? "" : " · unreleased"}</span></th>
                    <td className="pr-3 tabular-nums">{r.scopeSize}</td>
                    <td className="pr-3 tabular-nums">{fmtPct(r.coverage.design)}<span className="block text-xs text-slate-500">{r.coverage.source === "snapshot" ? "saved snapshot" : r.coverage.source === "current" ? "current" : "none"}</span></td>
                    <td className="pr-3 tabular-nums">{fmtPct(r.coverage.execution)}</td>
                    <td className="pr-3 tabular-nums">{r.regression.state === "restricted" ? "Restricted" : fmtPct(r.regression.completion)}</td>
                    <td className="pr-3 tabular-nums">{fmtCount(r.defects.total)}{r.defects.bySeverity.length > 0 && <span className="block text-xs text-slate-500">{r.defects.bySeverity.map((s) => `${s.name} ${s.count}`).join(", ")}</span>}</td>
                    <td className="pr-3 tabular-nums">{fmtCount(r.escapes)}</td>
                    <td className="pr-3 tabular-nums">{fmtPct(r.classification.share)}</td>
                    <td className="pr-3 text-xs">{r.verdictHistory.length === 0 ? "None" : r.verdictHistory.slice(-3).map((h) => `${fmtYmd(h.takenAt)}: ${h.verdict.replace("_", " ")}`).join("; ")}</td>
                    <td className="text-xs">{r.comparable ? "Yes" : <span className="text-amber-900">No: {r.reasons.join(" ")}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {c.pairs.some((p) => !p.comparable) && (
            <ul aria-label="Pairs that cannot be compared" className="list-disc space-y-0.5 pl-5 text-xs text-amber-900">
              {c.pairs.filter((p) => !p.comparable).map((p) => { const a = c.rows.find((r) => r.releaseId === p.fromId), b = c.rows.find((r) => r.releaseId === p.toId); return <li key={`${p.fromId}-${p.toId}`}>{a?.name} to {b?.name}: {p.reason}</li>; })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
