import { CARD, DATASETS, DATASET_LABEL, STATUS_LABEL, STATUS_STYLE, TD, TH, fmtDateTime, staleText, type Cell, type RepoRow } from "./shared";

function CellView({ c }: { c: Cell }) {
  return (
    <div className="space-y-0.5">
      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
      {c.status !== "none" && (
        <div className="text-xs text-slate-500">
          {c.coveredFrom && c.coveredTo ? <div>{fmtDateTime(c.coveredFrom).replace(/, \d\d:\d\d UTC/, "")} to {fmtDateTime(c.coveredTo).replace(/, \d\d:\d\d UTC/, "")}</div> : <div>Window: Unknown</div>}
          <div>Last success: {staleText(c.staleHours)}</div>
          <div>{c.itemCount} items</div>
          {c.note && <div>{c.note}</div>}
        </div>
      )}
      {c.status === "none" && c.note && <div className="text-xs text-slate-500">{c.note}</div>}
    </div>
  );
}

export default function CoverageSection({ repos, sourceCoverage }: { repos: RepoRow[]; sourceCoverage: (Cell & { source: string })[] }) {
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="cov-h">
      <h2 id="cov-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Coverage and freshness</h2>
      <p className="text-sm text-slate-600">What was actually fetched per repository. A dataset that was never fetched is Unknown, not zero. Metrics may claim only what the covered window supports.</p>
      {repos.length === 0 ? <p className="text-sm text-slate-500">No repositories to show.</p> : (
        <div className="relative overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <caption className="sr-only">Source coverage per repository and dataset</caption>
            <thead><tr><th scope="col" className={TH}>Repository</th>{DATASETS.map((d) => <th key={d} scope="col" className={TH}>{DATASET_LABEL[d]}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {repos.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className={`${TD} font-medium text-slate-900`}>{r.fullName}</th>
                  {DATASETS.map((d) => <td key={d} className={TD}><CellView c={r.coverage.find((c) => c.dataset === d) ?? { dataset: d, status: "none", coveredFrom: null, coveredTo: null, lastSuccessAt: null, lastAttemptAt: null, itemCount: 0, note: null, staleHours: null }} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sourceCoverage.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-slate-700">Source-level coverage</h3>
          <ul className="mt-1 space-y-1 text-sm text-slate-600">{sourceCoverage.map((s) => <li key={`${s.source}-${s.dataset}`}>{s.source} / {DATASET_LABEL[s.dataset]}: {STATUS_LABEL[s.status]}, last success {staleText(s.staleHours)}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
