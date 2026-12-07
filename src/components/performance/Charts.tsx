"use client";

import type { ReactNode } from "react";
import type { RollupRow } from "./RollupTable";

type HealthCounts = { red: number; yellow: number; green: number };
type WorkStatus = {
  backlog_point: number;
  in_progress_point: number;
  completed_point: number;
  backlog_task: number;
  in_progress_task: number;
  completed_task: number;
};
type EstimationBreakdown = Record<"ON_TIME" | "UNDER_ESTIMATE" | "OVER_ESTIMATE" | "UNKNOWN", number>;

const CHART_H = 160;

type Segment = { label: string; value: number; color: string };

function buildDonutArcs(
  segments: Segment[],
  total: number,
  r: number,
  cx: number,
  cy: number
): (Segment & { d: string })[] {
  const active = segments.filter((s) => s.value > 0);
  return active.reduce<{ offset: number; arcs: (Segment & { d: string })[] }>(
    (acc, seg) => {
      const frac = seg.value / total;
      const a0 = acc.offset * 2 * Math.PI - Math.PI / 2;
      const a1 = (acc.offset + frac) * 2 * Math.PI - Math.PI / 2;
      const x0 = cx + r * Math.cos(a0);
      const y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1);
      const y1 = cy + r * Math.sin(a1);
      const large = frac > 0.5 ? 1 : 0;
      const d = `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`;
      return {
        offset: acc.offset + frac,
        arcs: [...acc.arcs, { ...seg, d }],
      };
    },
    { offset: 0, arcs: [] }
  ).arcs;
}

function ChartShell({
  title,
  subtitle,
  admin,
  loading,
  empty,
  children,
}: {
  title: string;
  subtitle?: string;
  admin?: boolean;
  loading?: boolean;
  empty?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[220px] flex-col rounded-xl border border-slate-200/90 bg-slate-50/20 p-4 sm:p-5">
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
          {admin && (
            <span className="rounded-md border border-slate-200/80 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              admin
            </span>
          )}
        </div>
        {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
      </div>
      <div className={`flex flex-1 items-center ${loading ? "opacity-50" : ""}`}>
        {empty ? (
          <div className="w-full py-8 text-center text-sm text-slate-400">No data for this period</div>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

function DonutChart({
  segments,
  centerLabel,
}: {
  segments: Segment[];
  centerLabel: string;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const size = 120;
  const r = 44;
  const cx = size / 2;
  const cy = size / 2;
  const arcs = buildDonutArcs(segments, total, r, cx, cy);

  return (
    <div className="flex w-full flex-col items-center gap-6 py-2 sm:flex-row">
      <svg
        width={136}
        height={136}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={centerLabel}
        className="shrink-0"
      >
        <circle cx={cx} cy={cy} r={r} fill="#f1f5f9" />
        {arcs.map((a) => (
          <path key={a.label} d={a.d} fill={a.color}>
            <title>{`${a.label}: ${a.value}`}</title>
          </path>
        ))}
        <circle cx={cx} cy={cy} r={27} fill="#fff" />
        <text x={cx} y={cy - 2} textAnchor="middle" dominantBaseline="middle" fontSize="16" fontWeight="700" fill="#0f172a">
          {centerLabel}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" dominantBaseline="middle" fontSize="8" fontWeight="500" fill="#64748b">
          members
        </text>
      </svg>
      <ul className="w-full flex-1 space-y-2.5 text-xs">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1">
            <span className="inline-flex min-w-0 items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="truncate font-medium text-slate-700">{s.label}</span>
            </span>
            <span className="font-semibold tabular-nums text-slate-900">
              {s.value}{" "}
              <span className="font-normal text-slate-400">({total > 0 ? Math.round((s.value / total) * 100) : 0}%)</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HorizontalBarChart({
  rows,
  valueFormat = (n) => `${n}`,
}: {
  rows: { label: string; value: number; color: string }[];
  valueFormat?: (n: number) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="w-full space-y-3 py-1" role="img" aria-label="Horizontal bar chart">
      {rows.map((row) => (
        <div key={row.label} title={`${row.label}: ${valueFormat(row.value)}`}>
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">{row.label}</span>
            <span className="font-mono font-semibold tabular-nums text-slate-800">{valueFormat(row.value)}</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full" style={{ width: `${(row.value / max) * 100}%`, backgroundColor: row.color }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function StackedBarChart({
  segments,
  totalLabel,
}: {
  segments: Segment[];
  totalLabel: string;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const pctOf = (v: number) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);

  return (
    <div className="w-full space-y-3 py-2">
      <div className="flex h-6 w-full gap-0.5 overflow-hidden rounded-lg bg-slate-100 p-0.5" role="img" aria-label={totalLabel}>
        {segments
          .filter((seg) => seg.value > 0)
          .map((seg) => (
            <div
              key={seg.label}
              className="h-full first:rounded-l-md last:rounded-r-md"
              style={{ width: `${pctOf(seg.value)}%`, background: seg.color }}
              title={`${seg.label}: ${seg.value} (${pctOf(seg.value)}%)`}
            />
          ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {segments.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
              <span>{s.label}</span>
              <strong className="font-mono font-semibold tabular-nums text-slate-900">{s.value}</strong>
              {total > 0 && s.value > 0 && <span className="text-slate-400">({pctOf(s.value)}%)</span>}
            </span>
          ))}
        </div>
        <span className="font-mono text-[11px] font-medium tabular-nums text-slate-400">{totalLabel}</span>
      </div>
    </div>
  );
}

export default function Charts({
  isAdmin,
  loading,
  healthCounts,
  squadRollups,
  workStatus,
  estimationBreakdown,
}: {
  isAdmin: boolean;
  loading: boolean;
  healthCounts: HealthCounts | null;
  squadRollups: RollupRow[];
  workStatus: WorkStatus | undefined;
  estimationBreakdown: EstimationBreakdown | null;
}) {
  const healthTotal = healthCounts ? healthCounts.red + healthCounts.yellow + healthCounts.green : 0;
  const statusPoints =
    (workStatus?.backlog_point ?? 0) + (workStatus?.in_progress_point ?? 0) + (workStatus?.completed_point ?? 0);
  const estimationTotal = estimationBreakdown
    ? estimationBreakdown.ON_TIME +
      estimationBreakdown.UNDER_ESTIMATE +
      estimationBreakdown.OVER_ESTIMATE +
      estimationBreakdown.UNKNOWN
    : 0;

  const squadBars = squadRollups
    .filter((s) => s.completed_point > 0)
    .slice(0, 8)
    .map((s, i) => ({
      label: s.key,
      value: s.completed_point,
      color: ["#059669", "#0284c7", "#7c3aed", "#db2777", "#d97706", "#0d9488", "#4f46e5", "#64748b"][i % 8],
    }));

  const showHealth = isAdmin && healthCounts;
  const showEstimation = isAdmin && estimationBreakdown;
  const chartCount = 2 + (showHealth ? 1 : 0) + (showEstimation ? 1 : 0);

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
      <div className="mb-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">Visual summary</h2>
        <p className="mt-0.5 text-xs text-slate-400">Totals match the overview tiles above</p>
      </div>
      <div
        className={`grid gap-4 ${
          chartCount >= 3 ? "lg:grid-cols-2" : "lg:grid-cols-2"
        }`}
        style={{ minHeight: CHART_H }}
      >
        {showHealth && (
          <ChartShell
            title="KPI health"
            subtitle="Members by completion status"
            admin
            loading={loading}
            empty={healthTotal === 0}
          >
            <DonutChart
              centerLabel={`${healthTotal}`}
              segments={[
                { label: "Behind", value: healthCounts!.red, color: "#f87171" },
                { label: "Progressing", value: healthCounts!.yellow, color: "#fbbf24" },
                { label: "On track", value: healthCounts!.green, color: "#34d399" },
              ]}
            />
          </ChartShell>
        )}

        <ChartShell
          title="Completed points by squad"
          subtitle="Top squads in current filters"
          loading={loading}
          empty={squadBars.length === 0}
        >
          <HorizontalBarChart rows={squadBars} />
        </ChartShell>

        <ChartShell
          title="Work status distribution"
          subtitle="Assigned points by workflow column"
          loading={loading}
          empty={statusPoints === 0}
        >
          <StackedBarChart
            totalLabel={`${statusPoints} pts total`}
            segments={[
              { label: "To do", value: workStatus?.backlog_point ?? 0, color: "#fbbf24" },
              { label: "In progress", value: workStatus?.in_progress_point ?? 0, color: "#38bdf8" },
              { label: "Completed", value: workStatus?.completed_point ?? 0, color: "#34d399" },
            ]}
          />
        </ChartShell>

        {showEstimation && (
          <ChartShell
            title="Estimation accuracy"
            subtitle="Members by dominant estimate class"
            admin
            loading={loading}
            empty={estimationTotal === 0}
          >
            <StackedBarChart
              totalLabel={`${estimationTotal} members`}
              segments={[
                { label: "On time", value: estimationBreakdown!.ON_TIME, color: "#34d399" },
                { label: "Under", value: estimationBreakdown!.UNDER_ESTIMATE, color: "#38bdf8" },
                { label: "Over", value: estimationBreakdown!.OVER_ESTIMATE, color: "#f87171" },
                { label: "Unknown", value: estimationBreakdown!.UNKNOWN, color: "#cbd5e1" },
              ]}
            />
          </ChartShell>
        )}
      </div>
    </div>
  );
}
