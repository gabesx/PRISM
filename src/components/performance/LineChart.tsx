import { dayNumber, niceMax, pickTicks } from "@/lib/performance/chartMath";

// Dependency-free multi-series line chart over dates (inline SVG, responsive through the viewBox). The x axis is a real
// time scale, so uneven gaps between points read as gaps. Used by the Test Completion Report; kept generic.

export type LineSeries = { name: string; color: string; points: { date: string; value: number }[] };

const W = 640;
const H = 260;
const M = { l: 44, r: 14, t: 12, b: 34 };
const X_TICKS = 6;

const label = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

export default function LineChart({ series, title }: { series: LineSeries[]; title: string }) {
  const all = series.flatMap((s) => s.points);
  if (all.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-slate-300 text-sm text-slate-500">
        No data to chart yet.
      </div>
    );
  }

  const days = all.map((p) => dayNumber(p.date));
  const minDay = Math.min(...days);
  const maxDay = Math.max(...days);
  const yMax = niceMax(Math.max(...all.map((p) => p.value)));
  const plotW = W - M.l - M.r;
  const plotH = H - M.t - M.b;
  const x = (date: string) => M.l + (maxDay === minDay ? plotW / 2 : ((dayNumber(date) - minDay) / (maxDay - minDay)) * plotW);
  const y = (value: number) => M.t + plotH - (value / yMax) * plotH;
  const yTicks = Array.from({ length: 5 }, (_, i) => (yMax / 4) * i);
  const xTicks = pickTicks(all.map((p) => p.date), X_TICKS);
  const dots = all.length / series.length <= 40;
  const summary = `${title}: ${series.map((s) => `${s.name} ends at ${s.points[s.points.length - 1]?.value ?? 0}`).join(", ")}.`;

  return (
    <figure className="space-y-2">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="w-full">
        <title>{title}</title>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={M.l} x2={W - M.r} y1={y(tick)} y2={y(tick)} stroke="#e2e8f0" strokeWidth={1} />
            <text x={M.l - 6} y={y(tick) + 4} textAnchor="end" fontSize={11} fill="#64748b">
              {Number.isInteger(tick) ? tick : tick.toFixed(1)}
            </text>
          </g>
        ))}
        {xTicks.map((date) => (
          <text key={date} x={x(date)} y={H - 10} textAnchor={x(date) > W - M.r - 22 ? "end" : x(date) < M.l + 10 ? "start" : "middle"} fontSize={11} fill="#64748b">
            {label(date)}
          </text>
        ))}
        {series.map((s) => (
          <g key={s.name}>
            <polyline
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              points={s.points.map((p) => `${x(p.date)},${y(p.value)}`).join(" ")}
            />
            {dots &&
              s.points.map((p) => (
                <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r={3} fill={s.color}>
                  <title>{`${s.name}, ${label(p.date)}: ${p.value}`}</title>
                </circle>
              ))}
          </g>
        ))}
      </svg>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ backgroundColor: s.color }} />
            {s.name}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
