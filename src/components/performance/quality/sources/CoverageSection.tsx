import { CARD, DATASET_LABEL, STATUS_LABEL, STATUS_STYLE, TD, TH, fmtDateTime, staleText, type CoverageRow } from "./shared";

export default function CoverageSection({ rows }: { rows: CoverageRow[] }) {
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="qs-cov-h">
      <h2 id="qs-cov-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Coverage and freshness</h2>
      <p className="text-sm text-slate-600">What materialisation has actually processed. Complete means the whole dataset was processed without failure or truncation. A dataset that was never materialised is Unknown, not zero.</p>
      <div className="relative overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <caption className="sr-only">Coverage per dataset and scope</caption>
          <thead><tr>{["Scope", "Dataset", "Status", "Last success", "Items", "Note"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={`${r.scopeKey}-${r.dataset}`}>
                <th scope="row" className={`${TD} font-medium text-slate-900`}>{r.scopeKey === "global" ? "All projects" : r.scopeKey.replace("project:", "Project ")}</th>
                <td className={TD}>{DATASET_LABEL[r.dataset]}</td>
                <td className={TD}><span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                <td className={TD}>{r.lastSuccessAt ? <>{fmtDateTime(r.lastSuccessAt)}<div className="text-xs text-slate-500">{staleText(r.staleHours)}</div></> : staleText(null)}</td>
                <td className={TD}>{r.itemCount === null ? "Not shown" : r.status === "none" ? "Unknown" : r.itemCount}</td>
                <td className={TD}>{r.note ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
