import { barLayout, type BarDatum } from "./shared";

// Accessible bar chart: SVG bars with a printed value above every bar (never colour alone), partial buckets drawn hatched and labelled in the
// text alternative, and a visually hidden table carrying every value. Wide charts scroll inside their own wrapper, never the page.

const H = 120;

export function BarChart({ id, title, description, data, unit, labelEvery = 1 }: { id: string; title: string; description: string; data: BarDatum[]; unit?: string; labelEvery?: number }) {
  const width = Math.max(280, data.length * 26);
  const { bars } = barLayout(data, width, H);
  const hatch = `${id}-hatch`;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-semibold text-slate-900">{title}</figcaption>
      <div className="relative mt-2 overflow-x-auto">
        <svg role="img" aria-labelledby={`${id}-t ${id}-d`} viewBox={`0 -16 ${width} ${H + 40}`} width={width} height={H + 40} className="max-w-none text-slate-700">
          <title id={`${id}-t`}>{title}</title>
          <desc id={`${id}-d`}>{description}</desc>
          <defs>
            <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#e2e8f0" /><line x1="0" y1="0" x2="0" y2="6" stroke="#64748b" strokeWidth="2" /></pattern>
          </defs>
          <line x1="0" y1={H} x2={width} y2={H} stroke="#cbd5e1" />
          {bars.map((b, i) => (
            <g key={`${b.datum.label}-${i}`}>
              {b.datum.value === null ? (
                <text x={b.x + b.w / 2} y={H - 4} textAnchor="middle" fontSize="10" fill="#64748b">–</text>
              ) : (
                <>
                  <rect x={b.x} y={b.y} width={b.w} height={b.h} fill={b.datum.partial ? `url(#${hatch})` : "#334155"} stroke="#334155" strokeWidth={b.datum.partial ? 1 : 0} />
                  <text x={b.x + b.w / 2} y={Math.max(-4, b.y - 3)} textAnchor="middle" fontSize="10" fill="currentColor">{b.datum.text ?? b.datum.value}</text>
                </>
              )}
              {i % labelEvery === 0 && <text x={b.x + b.w / 2} y={H + 14} textAnchor="middle" fontSize="9" fill="#475569">{b.datum.label}</text>}
            </g>
          ))}
        </svg>
      </div>
      <details className="mt-1 text-xs text-slate-500">
        <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Show the values as a table</summary>
        <div className="relative overflow-x-auto">
          <table className="mt-1 w-full text-left text-xs">
            <caption className="sr-only">{title}</caption>
            <thead><tr><th scope="col" className="py-1 pr-3">Bucket</th><th scope="col">{unit ?? "Value"}</th></tr></thead>
            <tbody>
              {data.map((d, i) => (
                <tr key={`${d.label}-${i}`} className="border-t border-slate-100">
                  <th scope="row" className="py-0.5 pr-3 font-normal">{d.label}{d.partial ? " (partial bucket)" : ""}</th>
                  <td className="tabular-nums">{d.value === null ? "no data" : d.text ?? d.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
