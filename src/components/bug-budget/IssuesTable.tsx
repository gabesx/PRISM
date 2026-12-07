"use client";

import Link from "next/link";
import { MESSAGES, ageBadgeColor, isRecent, priorityColor, severityColor, statusColor, type BugBudgetRow, type DashboardQueryState } from "@/lib/performance/bugBudgetDomain";
import { BADGE, BADGE_BASE, COLUMN_DEFS, SORTABLE_COLUMN_FIELDS, formatDay, type ColumnId, type NavOptions, type Pagination } from "./bugBudgetUi";
import { BTN, CARD } from "./DashboardParts";
import { DebouncedInput } from "./DebouncedInput";

type Props = {
  issues: BugBudgetRow[]; pagination: Pagination | null; jiraBrowseBase: string; visible: Record<ColumnId, boolean>; state: DashboardQueryState; loading?: boolean;
  notice?: string | null; onChange: (next: DashboardQueryState, opts?: NavOptions) => void; onClearFilters: () => void;
};

const SORT_OPTIONS = [
  { label: "Newest First", sort: "created_date", direction: "desc" }, { label: "Oldest First", sort: "created_date", direction: "asc" },
  { label: "Priority", sort: "priority", direction: "desc" }, { label: "Severity", sort: "severity_issue", direction: "desc" },
  { label: "Project", sort: "project", direction: "asc" }, { label: "Assignee", sort: "assignee_final", direction: "asc" },
  { label: "Recently Closed", sort: "end_date", direction: "desc" }, { label: "Oldest Issues", sort: "defect_age_days", direction: "desc" },
];

// Every sortable column, both ways. The column headers sort the table on a wide screen; on a phone the table stacks into cards and its headers
// are hidden, so this select is then the only way to sort by (for example) Status or Reporter. Combinations already in SORT_OPTIONS are not repeated.
const COLUMN_SORT_OPTIONS = COLUMN_DEFS.flatMap((c) => {
  const field = SORTABLE_COLUMN_FIELDS[c.id];
  if (!field) return [];
  return (["asc", "desc"] as const)
    .filter((direction) => !SORT_OPTIONS.some((o) => o.sort === field && o.direction === direction))
    .map((direction) => ({ label: `${c.label} (${direction === "asc" ? "ascending" : "descending"})`, sort: field, direction }));
});

const jiraUrl = (base: string, key: string) => (base ? `${base.replace(/\/$/, "")}/${key}` : null);
const badge = (color: keyof typeof BADGE, text: string) => <span className={`${BADGE_BASE} ${BADGE[color]}`}>{text}</span>;

function Cell({ id, row, url, now }: { id: ColumnId; row: BugBudgetRow; url: string | null; now: string }) {
  switch (id) {
    case "key":
      return (
        <span className="whitespace-nowrap">
          {url ? (
            <a className="font-semibold text-blue-700 hover:underline" href={url} target="_blank" rel="noopener noreferrer">
              {row.jira_key}<span className="sr-only"> (opens in Jira, new tab)</span>
            </a>
          ) : <span className="font-semibold">{row.jira_key}</span>}{" "}
          <Link className="text-xs text-slate-600 hover:underline" href={`/bug-budget/${row.jira_key}`} aria-label={`Details for ${row.jira_key}`}>details</Link>
        </span>
      );
    case "project": return badge("secondary", row.project);
    case "summary": return <span className="block max-w-md truncate" title={row.summary ?? undefined}>{row.summary ?? "—"}</span>;
    case "status": return badge(statusColor(row.status), row.status ?? "—");
    case "priority": return badge(priorityColor(row.priority), row.priority ?? "—");
    case "severity": return badge(severityColor(row.severity_issue), row.severity_issue ?? "—");
    case "assignee": return <>{row.assignee_final || "Unassigned"}</>;
    case "tested_by": return <>{row.tested_by || "—"}</>;
    case "reporter": return <>{row.reporter || "—"}</>;
    case "created": return <>{formatDay(row.created_date)}</>;
    case "age":
      return (
        <span className="whitespace-nowrap">
          {badge(ageBadgeColor(row.defect_age_days), row.defect_age_days != null ? `${row.defect_age_days}d` : "—")}
          {isRecent(row.created_date, now) && <> {badge("info", "NEW")}</>}
        </span>
      );
    case "issue_type": return <>{row.issue_type || row.final_issue_type || "—"}</>;
    case "closed": return <>{row.is_open ? "Open" : "Closed"}</>;
    case "complete_date": return <>{formatDay(row.end_date)}</>;
    case "resolution_date": return <>{formatDay(row.resolved_date)}</>;
  }
}

function SearchBox({ initial, onCommit }: { initial: string; onCommit: (q: string) => void }) {
  return (
    <label className="text-xs font-semibold">
      Search
      <DebouncedInput className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm" type="text" initial={initial} placeholder="Key, summary, assignee, reporter…" onCommit={onCommit} />
    </label>
  );
}

export function IssuesTable({ issues, pagination, jiraBrowseBase, visible, state, loading, notice, onChange, onClearFilters }: Props) {
  const cols = COLUMN_DEFS.filter((c) => visible[c.id]);
  const now = new Date().toISOString();
  const sortValue = `${state.sort ?? "created_date"}:${state.direction ?? "desc"}`;
  const last = pagination?.last_page ?? 1;
  const current = pagination?.page ?? 1;
  const pages: number[] = [];
  for (let p = Math.max(1, current - 2); p <= Math.min(last, current + 2); p++) pages.push(p);

  return (
    <section className={CARD} aria-label="Bug/Defect Issues">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          Bug/Defect Issues
          {pagination && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">{pagination.total}</span>}
        </h2>
        <div className="flex flex-wrap items-end gap-3 text-sm text-slate-600">
          {pagination && <span role="status">Showing {pagination.from} to {pagination.to} of {pagination.total} results</span>}
          <label className="text-xs font-semibold">
            Per page
            <select
              className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
              value={state.per_page ?? "25"}
              onChange={(e) => onChange({ ...state, per_page: e.target.value, page: "1" })}
            >
              <option value="25">25</option><option value="50">50</option><option value="100">100</option>
            </select>
          </label>
          <SearchBox initial={state.q ?? ""} onCommit={(q) => onChange({ ...state, q, page: "1" }, { replace: true })} />
          <label className="text-xs font-semibold">
            Sort
            <select className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm" value={sortValue} onChange={(e) => { const [sort, direction] = e.target.value.split(":"); onChange({ ...state, sort, direction, page: "1" }); }}>
              {!SORT_OPTIONS.concat(COLUMN_SORT_OPTIONS).some((o) => `${o.sort}:${o.direction}` === sortValue) && <option value={sortValue} disabled hidden>Column sort</option>}
              {SORT_OPTIONS.map((o) => <option key={`${o.sort}:${o.direction}`} value={`${o.sort}:${o.direction}`}>{o.label}</option>)}
              <optgroup label="By column">
                {COLUMN_SORT_OPTIONS.map((o) => <option key={`${o.sort}:${o.direction}`} value={`${o.sort}:${o.direction}`}>{o.label}</option>)}
              </optgroup>
            </select>
          </label>
        </div>
      </div>
      {notice && <p className="mb-2 text-xs text-slate-500">{notice}</p>}

      {loading && issues.length === 0 ? (
        <div aria-busy="true" className="h-44 animate-pulse rounded-lg bg-slate-100" />
      ) : issues.length === 0 ? (
        <div className="py-12 text-center">
          <h3 className="font-semibold text-slate-800">{MESSAGES.M05}</h3>
          <p className="text-sm text-slate-500">{MESSAGES.M06}</p>
          <button type="button" className={`${BTN} mt-3`} onClick={onClearFilters}>Clear Filters</button>
        </div>
      ) : (
        <>
          <div role="region" tabIndex={0} aria-labelledby="bb-issues-caption" className={`@container overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
            <table className="w-full min-w-[1000px] text-left text-sm @max-xl:block @max-xl:min-w-0">
              <caption id="bb-issues-caption" className="sr-only">Bug/Defect issues, page {current} of {last}. Column headers with buttons sort the table.</caption>
              <thead className="border-b border-slate-200 bg-slate-50 @max-xl:hidden">
                <tr>
                  {cols.map((c) => {
                    const field = SORTABLE_COLUMN_FIELDS[c.id];
                    if (!field) return <th key={c.id} scope="col" className="px-3 py-2 text-xs font-bold text-slate-700">{c.label}</th>;
                    const active = (state.sort ?? "created_date") === field;
                    const direction = state.direction ?? "desc";
                    const next = active && direction === "asc" ? "desc" : "asc";
                    return (
                      <th key={c.id} scope="col" className="p-0" aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}>
                        <button type="button" className="block min-h-9 w-full px-3 py-2 text-left text-xs font-bold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700" onClick={() => onChange({ ...state, sort: field, direction: next, page: "1" })}>
                          {c.label}{active && <span aria-hidden="true">{direction === "asc" ? " ▲" : " ▼"}</span>}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 @max-xl:block @max-xl:divide-y-0">
                {issues.map((row) => {
                  const url = jiraUrl(jiraBrowseBase, row.jira_key);
                  return (
                    <tr key={row.jira_key} className="hover:bg-slate-50 @max-xl:mb-3 @max-xl:block @max-xl:rounded-lg @max-xl:border @max-xl:border-slate-200 @max-xl:px-3 @max-xl:py-2">
                      {cols.map((c) => <td key={c.id} data-label={c.label} className="px-3 py-2.5 align-top text-slate-700 @max-xl:flex @max-xl:items-baseline @max-xl:justify-between @max-xl:gap-4 @max-xl:px-0 @max-xl:py-1 @max-xl:before:shrink-0 @max-xl:before:text-xs @max-xl:before:font-semibold @max-xl:before:text-slate-600 @max-xl:before:content-[attr(data-label)]"><Cell id={c.id} row={row} url={url} now={now} /></td>)}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
            <span>Page {current} of {last}</span>
            <div className="flex gap-1">
              <button type="button" className={BTN} disabled={current <= 1} onClick={() => onChange({ ...state, page: String(current - 1) })} aria-label="Previous page">‹</button>
              {pages.map((p) => (
                <button key={p} type="button" className={p === current ? "rounded-md border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm text-white" : BTN} aria-current={p === current ? "page" : undefined} onClick={() => onChange({ ...state, page: String(p) })}>{p}</button>
              ))}
              <button type="button" className={BTN} disabled={current >= last} onClick={() => onChange({ ...state, page: String(current + 1) })} aria-label="Next page">›</button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
