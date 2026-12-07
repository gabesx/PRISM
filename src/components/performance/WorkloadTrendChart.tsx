"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { MONTH_NAMES, OVER_CAPACITY_PCT, STATUS_TEXT, type MonthCell } from "@/lib/performance/workloadTrend";

export type ChartSeries = {
  id: string;
  label: string;
  color: string;
  /** SVG dash pattern ("" = solid); engineers beyond the palette are told apart by it, never by colour alone. */
  dash: string;
  width: number;
  cells: MonthCell[];
};

const MONTH_SHORT = MONTH_NAMES.map((m) => m.slice(0, 3));
const PAD = { top: 14, right: 12, bottom: 28, left: 40 };
const fmtH = (n: number | null): string => (n === null ? "N/A" : `${Math.round(n * 10) / 10} h`);

/** Smallest "nice" y maximum above the data, never below 120 so the 100% line has headroom. Values above 100% are never clipped. */
export function yMaxFor(maxPct: number): number {
  return Math.max(120, Math.ceil((maxPct * 1.08) / 20) * 20);
}

type Focus = { series: number; month: number } | null;

/**
 * Responsive SVG line chart: one line per series over January-December. Lines are broken wherever a month has no value (N/A is never drawn as 0),
 * the current month is a hollow marker, future months are shaded and empty. Pointer: the nearest point shows its tooltip. Keyboard: the plot is
 * focusable; left/right move between months, up/down between series, Home/End jump, Escape clears. A text equivalent of every value is in the
 * table below the chart (and in `ChartDataTable`).
 */
export default function WorkloadTrendChart({ series, year, highlightId, label }: { series: ChartSeries[]; year: number; highlightId: string | null; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [focus, setFocus] = useState<Focus>(null);
  const [pointer, setPointer] = useState(false);
  const descId = useId();

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const read = () => setWidth(Math.max(260, Math.round(el.clientWidth)));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = Math.round(Math.min(380, Math.max(240, width * 0.46)));
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const values = series.flatMap((s) => s.cells.map((c) => c.pct)).filter((v): v is number => v !== null);
  const yMax = yMaxFor(values.length ? Math.max(...values) : 0);
  const x = (month: number) => PAD.left + ((month - 0.5) / 12) * plotW;
  const y = (pct: number) => PAD.top + plotH - (pct / yMax) * plotH;
  const step = yMax > 200 ? 50 : yMax > 120 ? 25 : 20;
  const ticks = Array.from({ length: Math.floor(yMax / step) + 1 }, (_, i) => i * step);
  const futureFrom = series[0]?.cells.findIndex((c) => c.status === "future") ?? -1;

  const select = (s: number, m: number) => setFocus({ series: Math.min(series.length - 1, Math.max(0, s)), month: Math.min(12, Math.max(1, m)) });

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    let best: { d: number; series: number; month: number } | null = null;
    series.forEach((s, si) =>
      s.cells.forEach((c) => {
        if (c.pct === null) return;
        const d = Math.hypot(x(c.month) - px, y(c.pct) - py);
        if (!best || d < best.d) best = { d, series: si, month: c.month };
      })
    );
    const hit = best as { d: number; series: number; month: number } | null;
    setPointer(true);
    setFocus(hit && hit.d <= 36 ? { series: hit.series, month: hit.month } : null);
  }

  function onKeyDown(e: KeyboardEvent<SVGSVGElement>) {
    if (series.length === 0) return;
    const cur = focus ?? { series: 0, month: 0 };
    const move: Record<string, () => void> = {
      ArrowRight: () => select(cur.series, cur.month === 0 ? 1 : cur.month + 1),
      ArrowLeft: () => select(cur.series, cur.month === 0 ? 12 : cur.month - 1),
      ArrowDown: () => select(cur.series + 1 >= series.length ? 0 : cur.series + 1, cur.month || 1),
      ArrowUp: () => select(cur.series - 1 < 0 ? series.length - 1 : cur.series - 1, cur.month || 1),
      Home: () => select(cur.series, 1),
      End: () => select(cur.series, 12),
      Escape: () => setFocus(null),
    };
    const fn = move[e.key];
    if (!fn) return;
    e.preventDefault();
    setPointer(false);
    fn();
  }

  const focused = focus && series[focus.series] ? { s: series[focus.series], c: series[focus.series].cells[focus.month - 1] } : null;
  const announce = focused
    ? `${focused.s.label}, ${MONTH_NAMES[focused.c.month - 1]} ${year}: ${focused.c.pct === null ? `N/A, ${STATUS_TEXT[focused.c.status]}` : `${focused.c.pct}% utilization, ${fmtH(focused.c.workloadHours)} recorded, ${fmtH(focused.c.capacityHours)} available`}`
    : "";
  const tipLeft = focused ? Math.min(Math.max(x(focused.c.month), 110), width - 110) : 0;
  const tipTop = focused && focused.c.pct !== null ? y(focused.c.pct) : PAD.top + plotH / 2;

  return (
    <div ref={wrap} className="relative w-full">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label={label}
        aria-describedby={descId}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => pointer && setFocus(null)}
        onBlur={() => !pointer && setFocus(null)}
        className="block max-w-full touch-pan-y rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        data-testid="trend-chart"
      >
        {futureFrom >= 0 && (
          <g>
            <rect x={PAD.left + (futureFrom / 12) * plotW} y={PAD.top} width={plotW - (futureFrom / 12) * plotW} height={plotH} fill="#f1f5f9" />
            {plotW - (futureFrom / 12) * plotW > 70 && (
              <text x={PAD.left + (futureFrom / 12) * plotW + 8} y={PAD.top + 14} fontSize="10" fill="#64748b">
                Not yet observed
              </text>
            )}
          </g>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth="1" />
            <text x={PAD.left - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#64748b">
              {t}%
            </text>
          </g>
        ))}
        {MONTH_SHORT.map((m, i) => (
          <text key={m} x={x(i + 1)} y={height - 9} textAnchor="middle" fontSize="10" fill="#64748b">
            {m}
          </text>
        ))}
        <line x1={PAD.left} x2={PAD.left + plotW} y1={y(OVER_CAPACITY_PCT)} y2={y(OVER_CAPACITY_PCT)} stroke="#b91c1c" strokeWidth="1.5" strokeDasharray="5 4" data-testid="capacity-line" />
        <text x={PAD.left + plotW - 2} y={y(OVER_CAPACITY_PCT) - 4} textAnchor="end" fontSize="10" fontWeight="600" fill="#b91c1c">
          100% capacity
        </text>
        {focus && <line x1={x(focus.month)} x2={x(focus.month)} y1={PAD.top} y2={PAD.top + plotH} stroke="#94a3b8" strokeWidth="1" />}

        {series.map((s) => {
          const dim = highlightId !== null && highlightId !== s.id;
          // A line is only drawn through consecutive months that have a value: an N/A month breaks it (it is never drawn as 0).
          const segments: MonthCell[][] = [];
          let open = false;
          for (const c of s.cells) {
            if (c.pct === null) {
              open = false;
              continue;
            }
            if (!open) {
              segments.push([]);
              open = true;
            }
            segments[segments.length - 1].push(c);
          }
          return (
            <g key={s.id} opacity={dim ? 0.18 : 1} data-series={s.id}>
              {segments
                .filter((seg) => seg.length > 1)
                .map((seg, i) => (
                  <polyline key={i} fill="none" stroke={s.color} strokeWidth={s.width} strokeDasharray={s.dash || undefined} strokeLinejoin="round" strokeLinecap="round" points={seg.map((c) => `${x(c.month)},${y(c.pct as number)}`).join(" ")} />
                ))}
              {s.cells.map((c) =>
                c.pct === null ? null : (
                  <circle key={c.month} cx={x(c.month)} cy={y(c.pct)} r={focus && series[focus.series] === s && focus.month === c.month ? 5.5 : 3.2} fill={c.status === "partial_month" ? "#ffffff" : s.color} stroke={s.color} strokeWidth="1.8" />
                )
              )}
            </g>
          );
        })}
      </svg>
      <p id={descId} className="sr-only">
        Line chart of monthly workload utilization for {year}. Use the arrow keys to move between months and engineers; the 100% line marks available project capacity and values above it are shown in full.
      </p>
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      {focused && (
        <div
          role="presentation"
          data-testid="trend-tooltip"
          className="pointer-events-none absolute z-10 w-52 -translate-x-1/2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
          style={{ left: tipLeft, top: Math.max(4, Math.min(height - 120, tipTop + 12)) }}
        >
          <div className="flex items-center gap-1.5 font-semibold text-slate-900">
            <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: focused.s.color }} />
            <span className="truncate">{focused.s.label}</span>
          </div>
          <div className="text-slate-500">
            {MONTH_NAMES[focused.c.month - 1]} {year}
            {focused.c.status === "partial_month" ? " · month to date" : ""}
          </div>
          {focused.c.pct === null ? (
            <div className="mt-1 text-slate-700">
              <strong>N/A</strong> · {STATUS_TEXT[focused.c.status]}
            </div>
          ) : (
            <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 tabular-nums">
              <dt className="text-slate-500">Utilization</dt>
              <dd className="text-right font-semibold text-slate-900">{focused.c.pct}%</dd>
              <dt className="text-slate-500">Recorded workload</dt>
              <dd className="text-right">{fmtH(focused.c.workloadHours)}</dd>
              <dt className="text-slate-500">Available capacity</dt>
              <dd className="text-right">{fmtH(focused.c.capacityHours)}</dd>
              <dt className="text-slate-500">Issues</dt>
              <dd className="text-right">
                {focused.c.issues}
                {focused.c.unknownHistory > 0 ? ` (+${focused.c.unknownHistory} n/a)` : ""}
              </dd>
            </dl>
          )}
        </div>
      )}
    </div>
  );
}
