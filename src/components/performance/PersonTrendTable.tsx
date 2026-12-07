"use client";

import { Sparkline } from "./dashboard/Sparkline";
import { DeltaPill } from "./dashboard/ui";

export type PersonMetric = {
  value: number;
  previous: number;
  change_pct: number | null;
  spark: number[];
};

export type PersonPageLink = { id: string; title: string; url: string | null; date: string | null };

export type PersonTrendTableRow = {
  key: string;
  name: string;
  sub?: string | null;
  mapped?: boolean;
  metrics: Record<string, PersonMetric>;
  // Optional drill-down payload, keyed by column (e.g. Confluence created/updated pages).
  pages?: Record<string, PersonPageLink[]>;
};

export type TrendColumn = { key: string; label: string };

function MetricCell({
  metric,
  onClick,
}: {
  metric: PersonMetric | undefined;
  onClick?: () => void;
}) {
  if (!metric) return <span className="text-slate-300">—</span>;
  // Clickable only when there's something to drill into.
  const clickable = Boolean(onClick) && metric.value > 0;
  const value = clickable ? (
    <button
      type="button"
      onClick={onClick}
      className="tabular-nums font-medium text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-2 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
    >
      {metric.value}
    </button>
  ) : (
    <span className="tabular-nums font-medium text-slate-800">{metric.value}</span>
  );
  return (
    <div className="flex items-center gap-2">
      <span className="h-8 w-16 shrink-0">
        <Sparkline values={metric.spark} compact />
      </span>
      {value}
      <DeltaPill changePct={metric.change_pct} size="xs" />
    </div>
  );
}

export default function PersonTrendTable({
  columns,
  rows,
  loading,
  emptyLabel = "No activity for the people assigned to you in this range.",
  onMetricClick,
}: {
  columns: TrendColumn[];
  rows: PersonTrendTableRow[];
  loading: boolean;
  emptyLabel?: string;
  // When provided, cells with a value become clickable (opens a drill-down list).
  onMetricClick?: (row: PersonTrendTableRow, columnKey: string) => void;
}) {
  if (loading && rows.length === 0) {
    return <div className="px-6 py-12 text-center text-sm text-slate-400">Loading…</div>;
  }
  if (rows.length === 0) {
    return <div className="px-6 py-12 text-center text-sm text-slate-500">{emptyLabel}</div>;
  }
  const minWidth = 220 + columns.length * 160;
  return (
    <div className={`overflow-x-auto px-6 pb-6 ${loading ? "opacity-50" : ""}`}>
      <table className="w-full text-sm" style={{ minWidth }}>
        <thead>
          <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <th className="py-2 pr-4">Person</th>
            {columns.map((c) => (
              <th key={c.key} className="px-3 py-2">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-slate-100">
              <td className="py-2.5 pr-4">
                <div className={`truncate font-medium ${row.mapped === false ? "text-slate-500" : "text-slate-800"}`}>
                  {row.name}
                </div>
                {row.sub && <div className="text-[11px] text-slate-400">{row.sub}</div>}
              </td>
              {columns.map((c) => (
                <td key={c.key} className="px-3 py-2.5">
                  <MetricCell
                    metric={row.metrics[c.key]}
                    onClick={onMetricClick ? () => onMetricClick(row, c.key) : undefined}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
