"use client";

// Minimal dependency-free grouped bar chart (inline SVG). Scales to the max
// across all series; responsive via viewBox. Built for the trends view but
// generic enough to reuse for the Phase 1 charts later.
export type TrendSeries = { name: string; color: string; values: number[] };

const W = 720;
const H = 200;
const PAD = { top: 14, right: 8, bottom: 26, left: 8 };

export default function TrendChart({
  labels,
  series,
  valueFormat = (n) => `${n}`,
}: {
  labels: string[];
  series: TrendSeries[];
  valueFormat?: (n: number) => string;
}) {
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const groups = labels.length;
  const groupW = plotW / Math.max(1, groups);
  const barGap = 2;
  const barW = Math.max(1, (groupW - barGap * (series.length + 1)) / series.length);
  const showValues = groups <= 12 && series.length === 1;
  const everyNth = Math.ceil(groups / 12); // thin out x labels when crowded

  return (
    <div>
      {series.length > 1 && (
        <div className="mb-1 flex items-center gap-3 text-[11px] text-slate-500">
          {series.map((s) => (
            <span key={s.name} className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={series.map((s) => s.name).join(", ")}>
        <line x1={PAD.left} y1={H - PAD.bottom} x2={W - PAD.right} y2={H - PAD.bottom} stroke="#e2e8f0" />
        {labels.map((label, gi) => {
          const gx = PAD.left + gi * groupW;
          return (
            <g key={gi}>
              {series.map((s, si) => {
                const v = s.values[gi] ?? 0;
                const h = (v / max) * plotH;
                const x = gx + barGap + si * (barW + barGap);
                const y = H - PAD.bottom - h;
                return (
                  <g key={s.name}>
                    <rect x={x} y={y} width={barW} height={h} rx={1} fill={s.color}>
                      <title>{`${label} · ${s.name}: ${valueFormat(v)}`}</title>
                    </rect>
                    {showValues && v > 0 && (
                      <text x={x + barW / 2} y={y - 3} textAnchor="middle" fontSize="9" fill="#475569">
                        {valueFormat(v)}
                      </text>
                    )}
                  </g>
                );
              })}
              {gi % everyNth === 0 && (
                <text x={gx + groupW / 2} y={H - PAD.bottom + 14} textAnchor="middle" fontSize="9" fill="#94a3b8">
                  {label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
