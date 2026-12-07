"use client";

import { useMemo, useState } from "react";
import { sortRollupRows } from "@/lib/performance/rollupSort";
import type { RollupRow } from "@/lib/performance/team";

function SortTh({
  col,
  children,
  className,
  rowSpan,
  colSpan,
  title,
  sort,
  sortDir,
  onToggle,
}: {
  col: string;
  children: string;
  className: string;
  rowSpan?: number;
  colSpan?: number;
  title?: string;
  sort: string;
  sortDir: "asc" | "desc";
  onToggle: (col: string) => void;
}) {
  const mark = sort === col ? (sortDir === "asc" ? " ▲" : " ▼") : "";
  return (
    <th
      rowSpan={rowSpan}
      colSpan={colSpan}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(col);
      }}
      className={`${className} font-semibold cursor-pointer select-none`}
    >
      {children}
      {mark}
    </th>
  );
}

export type { RollupRow };

// One row per squad or tribe. Same shape as the API (`team.ts` RollupRow).

const pct = (v: number | undefined) => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);

export default function RollupTable({
  rows,
  dimension,
  isAdmin,
  loading,
  showConfluence,
  onDrill,
}: {
  rows: RollupRow[];
  dimension: "squad" | "tribe";
  isAdmin: boolean;
  loading: boolean;
  showConfluence: boolean;
  onDrill: (key: string) => void;
}) {
  const [sort, setSort] = useState("completed_point");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const sorted = useMemo(() => sortRollupRows(rows, sort, sortDir), [rows, sort, sortDir]);
  const span = showConfluence ? 2 : 1;

  function toggleSort(col: string) {
    if (sort === col) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else {
      setSort(col);
      setSortDir(col === "key" ? "asc" : "desc");
    }
  }

  if (rows.length === 0) {
    return <div className="px-6 py-12 text-center text-sm text-slate-500">No data for this period.</div>;
  }
  const label = dimension === "squad" ? "Squad" : "Tribe";
  const thSort = { sort, sortDir, onToggle: toggleSort };

  return (
    <div className="overflow-x-auto border-t border-slate-100">
      <table className="w-full text-sm whitespace-nowrap">
        <thead className="text-[11px] uppercase tracking-wide text-slate-500">
          <tr className="border-b border-slate-100">
            <SortTh {...thSort} col="key" rowSpan={span} className="px-4 py-2 text-left">
              {label}
            </SortTh>
            <SortTh {...thSort} col="member_count" rowSpan={span} className="px-3 py-2 text-right">
              Members
            </SortTh>
            <SortTh {...thSort} col="completed_point" rowSpan={span} className="px-3 py-2 text-right bg-emerald-50 text-emerald-700">
              Completed
            </SortTh>
            <SortTh {...thSort} col="total_point" rowSpan={span} className="px-3 py-2 text-right bg-slate-50">
              Total
            </SortTh>
            <SortTh {...thSort} col="completion_rate" rowSpan={span} className="px-3 py-2 text-right">
              Completion
            </SortTh>
            <SortTh {...thSort} col="expected_points" rowSpan={span} className="px-3 py-2 text-right">
              Capacity
            </SortTh>
            <SortTh {...thSort} col="defect_count" rowSpan={span} className="px-3 py-2 text-right bg-pink-50 text-pink-700">
              Def
            </SortTh>
            <SortTh {...thSort} col="bug_count" rowSpan={span} className="px-3 py-2 text-right bg-pink-50 text-pink-700">
              Bug
            </SortTh>
            {showConfluence && (
              <th
                colSpan={2}
                className="px-3 py-2 text-center font-semibold bg-indigo-50 text-indigo-800"
                title="Confluence pages in the selected date range. Updated = pages whose latest edit in range was by a member of this group."
              >
                Confluence
              </th>
            )}
            <SortTh {...thSort}
              col="github_pr_total"
              rowSpan={span}
              className="px-3 py-2 text-right bg-slate-50"
              title="Merged GitHub pull requests in the selected date range, summed across members with a linked login."
            >
              GitHub PR Total
            </SortTh>
            <SortTh {...thSort} col="carry_over_rate" rowSpan={span} className="px-3 py-2 text-right">
              Carry-ov.
            </SortTh>
            {isAdmin && (
              <>
                <SortTh {...thSort} col="utilization_ratio" rowSpan={span} className="px-3 py-2 text-right">
                  Util.
                </SortTh>
                <SortTh {...thSort} col="avg_score" rowSpan={span} className="px-3 py-2 text-right">
                  Avg score
                </SortTh>
                <SortTh {...thSort} col="health" rowSpan={span} className="px-3 py-2 text-center">
                  Health
                </SortTh>
              </>
            )}
          </tr>
          {showConfluence && (
            <tr className="border-b border-slate-100">
              <SortTh {...thSort} col="confluence_created" className="px-3 py-1.5 text-right bg-indigo-50">
                Created
              </SortTh>
              <SortTh {...thSort} col="confluence_updated" className="px-3 py-1.5 text-right bg-indigo-50">
                Updated
              </SortTh>
            </tr>
          )}
        </thead>
        <tbody className={loading ? "opacity-50" : ""}>
          {sorted.map((r) => {
            const drillable = r.key !== "Unassigned";
            return (
              <tr
                key={r.key}
                onClick={() => drillable && onDrill(r.key)}
                className={`border-b border-slate-50 ${drillable ? "cursor-pointer hover:bg-slate-50/60" : ""}`}
                title={drillable ? `Drill into ${r.key}` : undefined}
              >
                <td className="px-4 py-2.5 font-medium text-slate-900">
                  {r.key}
                  {drillable && <span className="ml-1 text-slate-300">›</span>}
                </td>
                <td className="px-3 py-2.5 text-right text-slate-600">{r.member_count}</td>
                <td className="px-3 py-2.5 text-right bg-emerald-50/50 font-semibold text-emerald-800">{r.completed_point}</td>
                <td className="px-3 py-2.5 text-right bg-slate-50/50">{r.total_point}</td>
                <td className="px-3 py-2.5 text-right">
                  <span className="font-medium">{pct(r.completion_rate)}</span>
                  <div className="ml-auto mt-0.5 h-0.5 w-12 rounded bg-slate-200 overflow-hidden">
                    <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, r.completion_rate * 100)}%` }} />
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right text-slate-600">{r.expected_points}</td>
                <td className="px-3 py-2.5 text-right bg-pink-50/40 text-slate-600">{r.defect_count}</td>
                <td className="px-3 py-2.5 text-right bg-pink-50/40 text-slate-600">{r.bug_count}</td>
                {showConfluence && (
                  <>
                    <td className="px-3 py-2.5 text-right bg-indigo-50/40 text-slate-600">{r.confluence_created ?? 0}</td>
                    <td className="px-3 py-2.5 text-right bg-indigo-50/40 text-slate-600">{r.confluence_updated ?? 0}</td>
                  </>
                )}
                <td className="px-3 py-2.5 text-right bg-slate-50/50 text-slate-800 font-medium">{r.github_pr_total ?? 0}</td>
                <td className="px-3 py-2.5 text-right text-slate-600">{pct(r.carry_over_rate)}</td>
                {isAdmin && (
                  <>
                    <td className="px-3 py-2.5 text-right text-slate-600">
                      {r.utilization_ratio == null ? "—" : `${Math.round(r.utilization_ratio * 100)}%`}
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-slate-900">{(r.avg_score ?? 0).toFixed(2)}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-center gap-1 text-[11px] font-semibold">
                        <span className="rounded bg-red-50 text-red-700 px-1.5 py-0.5">{r.health_counts?.red ?? 0}</span>
                        <span className="rounded bg-amber-50 text-amber-700 px-1.5 py-0.5">{r.health_counts?.yellow ?? 0}</span>
                        <span className="rounded bg-emerald-50 text-emerald-700 px-1.5 py-0.5">{r.health_counts?.green ?? 0}</span>
                      </div>
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
