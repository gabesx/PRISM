import { CAP_LABEL, CAP_STYLE, CARD, TD, TH, type Capability } from "./shared";

export default function MatrixSection({ capabilities }: { capabilities: Capability[] }) {
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="qs-matrix-h">
      <h2 id="qs-matrix-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Provider and contract matrix</h2>
      <p className="text-sm text-slate-600">Jira-derived datasets come from the Jira sync the application already runs; nothing new is fetched. Per-test pass and fail results are not supplied by any source: that dataset is a contract only and is never estimated.</p>
      <div className="relative overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <caption className="sr-only">Which quality datasets are supplied and by what</caption>
          <thead><tr><th scope="col" className={TH}>Dataset</th><th scope="col" className={TH}>Status</th><th scope="col" className={TH}>What it means</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {capabilities.map((c) => (
              <tr key={c.dataset}>
                <th scope="row" className={`${TD} font-medium text-slate-900`}>{c.label}</th>
                <td className={TD}><span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-xs ${CAP_STYLE[c.status]}`}>{CAP_LABEL[c.status]}</span></td>
                <td className={TD}>{c.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
