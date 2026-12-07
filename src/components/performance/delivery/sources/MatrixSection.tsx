import { CARD, DATASETS, DATASET_LABEL, MATRIX_LABEL, MATRIX_STYLE, TD, TH, type MatrixRow } from "./shared";

export default function MatrixSection({ matrix }: { matrix: MatrixRow[] }) {
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="matrix-h">
      <h2 id="matrix-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Provider capability matrix</h2>
      <p className="text-sm text-slate-600">Only Live cells are fetched. Contract only means the data shape exists but nothing is ingested. Incidents are unavailable until a source is connected; nothing is inferred from CI failures.</p>
      <div className="relative overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <caption className="sr-only">Which providers supply which datasets</caption>
          <thead><tr><th scope="col" className={TH}>Provider</th>{DATASETS.map((d) => <th key={d} scope="col" className={TH}>{DATASET_LABEL[d]}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {matrix.map((p) => (
              <tr key={p.provider}>
                <th scope="row" className={`${TD} font-medium text-slate-900`}>{p.label}</th>
                {DATASETS.map((d) => {
                  const c = p.cells.find((x) => x.dataset === d);
                  return <td key={d} className={TD}>{c ? <span title={c.note} className={`inline-block rounded-full border px-2 py-0.5 text-xs ${MATRIX_STYLE[c.status]}`}>{MATRIX_LABEL[c.status]}</span> : "-"}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
