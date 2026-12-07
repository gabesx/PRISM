"use client";

import { useReducer, useState } from "react";
import RowEditor from "./RowEditor";
import { ACTION_COPY, actionReducer, submitDeletionAction, type ActionState, type DeletionActionKind } from "./deletionAction";
import {
  TRACKER_MISSING_FIELD_LABELS,
  type TrackerDirection,
  type TrackerLinkedIssue,
  type TrackerMissingFieldKey,
  type TrackerRow,
  type TrackerSortColumn,
  type TrackerTab,
} from "@/lib/performance/qaTracker";

export type TrackerTableRow = TrackerRow & { missing: TrackerMissingFieldKey[]; missing_description: string[] };

type Props = {
  rows: TrackerTableRow[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  jiraBrowseBase: string;
  view: TrackerTab;
  descriptionSynced: boolean;
  /** Administrators only: shows the Mark as Deleted / Restore actions. The server enforces the same rule. */
  canManageDeletions?: boolean;
  /** Administrators only: Edit (and Delete) on every row. The server enforces the same rule. */
  canEditRows?: boolean;
  /** Called after an action changed (or may have changed) the lists, so the page reloads. */
  onDeletionChanged?: () => void;
  sort: TrackerSortColumn | null;
  direction: TrackerDirection | null;
  onSortChange: (column: TrackerSortColumn) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
};

const CELL = "px-3 py-2.5 align-top text-sm text-slate-700";
const EMPTY = "text-sm text-slate-400";
const LINK = "font-semibold whitespace-nowrap text-blue-700 hover:underline";
const PILL = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap";

function SortableTh({
  column,
  label,
  sort,
  direction,
  onSortChange,
}: {
  column: TrackerSortColumn;
  label: string;
  sort: TrackerSortColumn | null;
  direction: TrackerDirection | null;
  onSortChange: (column: TrackerSortColumn) => void;
}) {
  const active = sort === column;
  const ariaSort = !active ? "none" : direction === "desc" ? "descending" : "ascending";
  return (
    <th aria-sort={ariaSort} className="whitespace-nowrap px-3 py-2.5 text-left">
      <button
        type="button"
        onClick={() => onSortChange(column)}
        className="group inline-flex items-center gap-1.5 text-xs font-bold text-slate-700"
      >
        {label}
        <span
          aria-hidden
          className={`text-[0.7rem] ${active ? "text-blue-700" : "text-slate-400 group-hover:text-blue-700"}`}
        >
          {active ? (direction === "desc" ? "▼" : "▲") : "↕"}
        </span>
      </button>
    </th>
  );
}

const jiraUrl = (base: string, key: string): string | null =>
  base && key ? `${base.replace(/\/$/, "")}/${key}` : null;

function truncate(text: string | null | undefined, n = 120): string {
  if (!text) return "N/A";
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

function formatDate(value: string | null): string {
  if (!value) return "N/A";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 10);
  return new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", month: "short", day: "2-digit", year: "numeric" }).format(d);
}

function formatDateTime(value: string | null): string {
  if (!value) return "N/A";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 16);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

function issueTypeClass(issueType: string): string {
  return issueType.toLowerCase().includes("bug") ? "bg-red-100 text-red-800" : "bg-orange-100 text-orange-800";
}

function severityClass(severity: string): string {
  const s = severity.toLowerCase();
  if (s.includes("critical") || s.includes("blocker")) return "bg-red-100 text-red-800";
  if (s.includes("major") || s.includes("high")) return "bg-orange-100 text-orange-800";
  if (s.includes("moderate") || s.includes("medium")) return "bg-yellow-100 text-yellow-800";
  if (s.includes("minor") || s.includes("low")) return "bg-green-100 text-green-800";
  return "bg-slate-100 text-slate-700";
}

function statusClass(status: string | null): string {
  const s = (status ?? "").toLowerCase();
  if (s.includes("done") || s.includes("closed") || s.includes("resolved")) return "bg-green-100 text-green-800";
  if (s.includes("progress") || s.includes("review")) return "bg-orange-100 text-orange-700";
  if (s.includes("open") || s.includes("to do") || s.includes("backlog")) return "bg-blue-100 text-blue-700";
  return "bg-slate-100 text-slate-700";
}

function JiraKey({ base, issueKey }: { base: string; issueKey: string }) {
  const url = jiraUrl(base, issueKey);
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>
      {issueKey}
    </a>
  ) : (
    <span className="font-semibold">{issueKey}</span>
  );
}

function LinkedIssuesCell({ value, base }: { value: TrackerLinkedIssue[]; base: string }) {
  if (value.length === 0) return <span className={EMPTY}>—</span>;
  return (
    <div className="flex max-w-[220px] flex-col gap-1">
      {value.map((l) => (
        <span key={`${l.key}-${l.type}`} className="flex flex-wrap items-center gap-1.5 text-sm">
          <JiraKey base={base} issueKey={l.key} />
          <span className={`text-xs ${l.testExecution ? "font-semibold text-green-800" : "text-slate-500"}`}>{l.type}</span>
        </span>
      ))}
    </div>
  );
}

function Badges({ items }: { items: string[] }) {
  if (items.length === 0) return <>—</>;
  return (
    <div className="flex max-w-[220px] flex-wrap gap-1">
      {items.map((label) => (
        <span
          key={label}
          className="inline-flex whitespace-nowrap rounded-full border border-red-400 bg-rose-50 px-2 py-0.5 text-xs font-semibold text-red-700"
        >
          {label}
        </span>
      ))}
    </div>
  );
}

/**
 * Description cell. The list only carries a preview; "Show more" fetches the full text for that one issue and caches it.
 * Independent of the missing-description validation: it shows the real text whenever it is synced.
 */
export function DescriptionCell({ row }: { row: TrackerTableRow }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  if (row.descriptionState === "not_synced") {
    return (
      <span className={EMPTY} title="This description has not been retrieved from Jira yet">
        Not synced
      </span>
    );
  }
  if (row.descriptionState === "empty") {
    return <span className={EMPTY}>No description</span>;
  }

  const preview = row.description ?? "";
  const hasMore = row.descriptionLength > preview.length;

  async function toggle() {
    if (expanded) return setExpanded(false);
    setExpanded(true);
    if (full !== null || !hasMore) return;
    setLoading(true);
    setError(false);
    try {
      const res = await fetch(`/api/qa/tracker/${encodeURIComponent(row.key)}/description`);
      const body = await res.json();
      if (!res.ok || !body.success) throw new Error(body.message ?? "failed");
      setFull(String(body.description ?? ""));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  const text = expanded && full !== null ? full : preview;
  return (
    <div className="min-w-[16rem] max-w-md">
      <div
        className={`whitespace-pre-wrap break-words ${expanded ? "max-h-96 overflow-y-auto" : "line-clamp-4"}`}
        data-testid={`description-${row.key}`}
      >
        {text}
        {!expanded && hasMore ? "…" : ""}
      </div>
      {loading && <div className={EMPTY}>Loading…</div>}
      {error && <div className="text-xs text-red-600">Could not load the full description.</div>}
      {(hasMore || preview.split("\n").length > 4) && (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          className="mt-1 text-xs font-semibold text-blue-700 hover:underline"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** One administrator action with an explicit confirmation step (idle -> confirming -> submitting -> done | error). */
export function DeletionAction({ issueKey, action, onChanged }: { issueKey: string; action: DeletionActionKind; onChanged?: () => void }) {
  const [state, dispatch] = useReducer(actionReducer, { phase: "idle" } as ActionState);
  const copy = ACTION_COPY[action];

  async function confirm() {
    dispatch({ type: "submit" });
    const result = await submitDeletionAction(issueKey, action);
    if (result.ok) {
      dispatch({ type: "succeeded", message: result.message });
      onChanged?.();
    } else {
      dispatch({ type: "failed", message: result.message });
      if (result.refresh) onChanged?.();
    }
  }

  if (state.phase === "done") return <span className="text-xs text-green-700">{state.message}</span>;
  if (state.phase === "idle" || state.phase === "error") {
    return (
      <div className="max-w-[16rem]">
        <button
          type="button"
          onClick={() => dispatch({ type: "ask" })}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          {copy.button}
        </button>
        {state.phase === "error" && (
          <div role="alert" className="mt-1 text-xs text-red-700">
            {state.message}
          </div>
        )}
      </div>
    );
  }
  return (
    <div role="alertdialog" aria-label={copy.title(issueKey)} className="w-[18rem] max-w-full rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-slate-800">
      <div className="font-semibold">{copy.title(issueKey)}</div>
      <p className="mt-1">{copy.body}</p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={state.phase === "submitting"}
          onClick={confirm}
          className="rounded-md border border-red-700 bg-red-700 px-2.5 py-1 font-semibold text-white disabled:opacity-50"
        >
          {state.phase === "submitting" ? "Working…" : copy.confirm}
        </button>
        <button
          type="button"
          disabled={state.phase === "submitting"}
          onClick={() => dispatch({ type: "cancel" })}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function QaTrackerTable({
  rows,
  total,
  page,
  pageSize,
  loading,
  jiraBrowseBase,
  view,
  descriptionSynced,
  canManageDeletions = false,
  canEditRows = false,
  onDeletionChanged,
  sort,
  direction,
  onSortChange,
  onPageChange,
  onPageSizeChange,
}: Props) {
  const showMissing = view === "missing_fields";
  const showNoLinkedTest = view === "no_linked_test";
  const showDeleted = view === "deleted";
  const showCandidates = view === "potentially_deleted";
  const plainKey = showDeleted || showCandidates; // neither exists in Jira any more as far as we can tell: no link
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  const th = (column: TrackerSortColumn, label: string) => (
    <SortableTh key={column} column={column} label={label} sort={sort} direction={direction} onSortChange={onSortChange} />
  );

  const pages: number[] = [];
  for (let p = Math.max(1, page - 2); p <= Math.min(lastPage, page + 2); p++) pages.push(p);
  const pageBtn = "rounded-md border px-3 py-1 text-sm disabled:opacity-40";

  const description = (row: TrackerTableRow) => <DescriptionCell row={row} />;

  const typeCell = (row: TrackerTableRow) => (
    <td className={CELL}>
      <span className={`${PILL} ${issueTypeClass(row.issueType)}`}>{row.issueType || "—"}</span>
    </td>
  );
  const keyCell = (row: TrackerTableRow) => (
    <td className={CELL}>
      <JiraKey base={jiraBrowseBase} issueKey={row.key} />
    </td>
  );
  const summaryCell = (row: TrackerTableRow) => (
    <td className={CELL}>
      <span title={row.summary || undefined}>{truncate(row.summary, 90)}</span>
    </td>
  );
  // A deleted (or missing) issue has no page in Jira, so the key is plain text (the record is kept for historical review).
  const deletedKeyCell = (row: TrackerTableRow) => (
    <td className={CELL}>
      <span className="font-semibold whitespace-nowrap text-slate-700" title={showCandidates ? "Jira reports this issue missing. It is kept until an administrator decides." : "Deleted in Jira. This record is kept for historical review."}>
        {row.key}
      </span>
    </td>
  );
  const parentCell = (row: TrackerTableRow) => (
    <td className={CELL}>
      {row.parentKey ? <JiraKey base={jiraBrowseBase} issueKey={row.parentKey} /> : <span className={EMPTY}>No Parent</span>}
    </td>
  );
  const nullable = (v: string | null) => v || "N/A";
  // Administrator actions on an ACTIVE row: Edit, and Delete (a soft delete: the row moves to Deleted Issues).
  const rowActions = (row: TrackerTableRow) => (
    <div className="flex flex-col items-start gap-1.5">
      <RowEditor issueKey={row.key} onSaved={onDeletionChanged} />
      <DeletionAction issueKey={row.key} action="force_delete" onChanged={onDeletionChanged} />
    </div>
  );

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          Issues
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">{total}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500">
          <span>
            Showing {from} to {to} of {total} results
          </span>
          <label className="flex items-center gap-2">
            Per page
            <select
              value={String(pageSize)}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-700"
            >
              <option value="25">25</option>
              <option value="50">50</option>
              <option value="100">100</option>
            </select>
          </label>
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <div className="h-44 animate-pulse rounded-lg bg-slate-100" />
      ) : rows.length === 0 ? (
        <div className="py-12 text-center">
          <h3 className="font-semibold text-slate-800">{showDeleted ? "No deleted issues" : showCandidates ? "No potentially deleted issues" : "No issues found"}</h3>
          <p className="text-sm text-slate-500">
            {showDeleted
              ? "No issue in this year has been marked as deleted. An administrator confirms deletions from the Potentially Deleted tab."
              : showCandidates
                ? "A periodic check against Jira lists issues Jira can no longer find here, for an administrator to review."
                : "Try adjusting filters or switching tabs."}
          </p>
        </div>
      ) : (
        <>
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
            <table className={`w-full ${showNoLinkedTest ? "min-w-[1100px]" : plainKey ? "min-w-[1700px]" : "min-w-[1500px]"} text-left`} data-view={view}>
              <thead className="border-b border-slate-200 bg-slate-50">
                <tr>
                  {showCandidates ? (
                    <>
                      {th("issue_type", "Issue Type")}
                      {th("jira_key", "JIRA Key")}
                      {th("summary", "Summary")}
                      {th("status", "Status")}
                      {th("assignee", "Assignee")}
                      {th("reporter", "Reporter")}
                      {th("project", "Project")}
                      {th("created_date", "Created Date")}
                      {th("missing_since", "First Missing In Jira")}
                      {th("verified_at", "Last Verified")}
                      {th("description", "Description")}
                      <th className="px-3 py-2.5 text-left text-xs font-bold text-slate-700">Action</th>
                    </>
                  ) : showDeleted ? (
                    <>
                      {th("issue_type", "Issue Type")}
                      {th("jira_key", "JIRA Key")}
                      {th("summary", "Summary")}
                      {th("status", "Original Status")}
                      {th("assignee", "Assignee")}
                      {th("reporter", "Reporter")}
                      {th("project", "Project")}
                      {th("created_date", "Created Date")}
                      {th("deleted_at", "Deleted In Jira (Detected)")}
                      {th("deleted_by", "Marked By")}
                      {th("verified_at", "Last Verified")}
                      {th("description", "Description")}
                      {(canManageDeletions || canEditRows) && <th className="px-3 py-2.5 text-left text-xs font-bold text-slate-700">Action</th>}
                    </>
                  ) : showNoLinkedTest ? (
                    <>
                      {th("issue_type", "Issue Type")}
                      {th("jira_key", "JIRA Key")}
                      {th("summary", "Summary")}
                      {th("reporter", "Reporter")}
                      {th("project", "Project")}
                      {th("status", "Status")}
                      {th("description", "Description")}
                      {th("linked_issues", "Linked Issues")}
                      {th("parent", "Parent")}
                      {canEditRows && <th className="px-3 py-2.5 text-left text-xs font-bold text-slate-700">Actions</th>}
                    </>
                  ) : (
                    <>
                      {th("issue_type", "Issue Type")}
                      {th("jira_key", "JIRA Key")}
                      {th("summary", "Summary")}
                      {showMissing && th("missing_fields", "Missing Fields")}
                      {th("reporter", "Reporter")}
                      {th("creator", "Creator")}
                      {th("owner", "Owner/Ownership")}
                      {th("created_date", "Created Date")}
                      {th("end_date", "End Date")}
                      {th("parent", "Parent")}
                      {th("description", "Description")}
                      {th("labels", "Labels")}
                      {th("severity_issue", "Severity")}
                      {th("service_feature", "Service/Feature")}
                      {showMissing && th("missing_description_fields", "Missing Description Fields")}
                      {canEditRows && <th className="px-3 py-2.5 text-left text-xs font-bold text-slate-700">Actions</th>}
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={row.key}>
                    {typeCell(row)}
                    {plainKey ? deletedKeyCell(row) : keyCell(row)}
                    {summaryCell(row)}
                    {showCandidates ? (
                      <>
                        <td className={CELL}>
                          <span className={`${PILL} ${statusClass(row.status)}`}>{row.status || "—"}</span>
                        </td>
                        <td className={CELL}>{nullable(row.assignee)}</td>
                        <td className={CELL}>{nullable(row.reporter)}</td>
                        <td className={CELL}>{row.project || "—"}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDate(row.createdDate)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDateTime(row.jiraMissingSince)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDateTime(row.jiraVerifiedAt)}</td>
                        <td className={CELL}>{description(row)}</td>
                        <td className={CELL}>
                          {canManageDeletions || canEditRows ? (
                            <div className="flex flex-col items-start gap-1.5">
                              {canManageDeletions && <DeletionAction issueKey={row.key} action="mark_deleted" onChanged={onDeletionChanged} />}
                              {canEditRows && <RowEditor issueKey={row.key} onSaved={onDeletionChanged} />}
                            </div>
                          ) : (
                            <span className={EMPTY}>Administrators only</span>
                          )}
                        </td>
                      </>
                    ) : showDeleted ? (
                      <>
                        <td className={CELL}>
                          <span className={`${PILL} ${statusClass(row.status)}`}>{row.status || "—"}</span>
                        </td>
                        <td className={CELL}>{nullable(row.assignee)}</td>
                        <td className={CELL}>{nullable(row.reporter)}</td>
                        <td className={CELL}>{row.project || "—"}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDate(row.createdDate)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDateTime(row.jiraDeletedAt)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{row.jiraMovedToKey ? `Moved to ${row.jiraMovedToKey}` : (row.deletedBy ?? "—")}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDateTime(row.jiraVerifiedAt)}</td>
                        <td className={CELL}>{description(row)}</td>
                        {(canManageDeletions || canEditRows) && (
                          <td className={CELL}>
                            <div className="flex flex-col items-start gap-1.5">
                              {canManageDeletions && <DeletionAction issueKey={row.key} action="restore" onChanged={onDeletionChanged} />}
                              {canEditRows && <RowEditor issueKey={row.key} onSaved={onDeletionChanged} />}
                            </div>
                          </td>
                        )}
                      </>
                    ) : showNoLinkedTest ? (
                      <>
                        <td className={CELL}>{nullable(row.reporter)}</td>
                        <td className={CELL}>{row.project || "—"}</td>
                        <td className={CELL}>
                          <span className={`${PILL} ${statusClass(row.status)}`}>{row.status || "—"}</span>
                        </td>
                        <td className={CELL}>{description(row)}</td>
                        <td className={CELL}>
                          <LinkedIssuesCell value={row.linkedIssues} base={jiraBrowseBase} />
                        </td>
                        {parentCell(row)}
                        {canEditRows && <td className={CELL}>{rowActions(row)}</td>}
                      </>
                    ) : (
                      <>
                        {showMissing && (
                          <td className={CELL}>
                            <Badges items={row.missing.map((k) => TRACKER_MISSING_FIELD_LABELS[k])} />
                          </td>
                        )}
                        <td className={CELL}>{nullable(row.reporter)}</td>
                        <td className={CELL}>{nullable(row.reporter)}</td>
                        <td className={CELL}>{nullable(row.owner)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDate(row.createdDate)}</td>
                        <td className={`${CELL} whitespace-nowrap`}>{formatDate(row.endDate)}</td>
                        {parentCell(row)}
                        <td className={CELL}>{description(row)}</td>
                        <td className={CELL}>
                          <div className="flex max-w-[180px] flex-wrap gap-1">
                            {row.labels.length === 0 ? (
                              <span className={EMPTY}>N/A</span>
                            ) : (
                              <>
                                {row.labels.slice(0, 3).map((label) => (
                                  <span key={label} className="rounded-full bg-slate-200 px-2 py-0.5 text-[0.7rem] text-slate-700">
                                    {label}
                                  </span>
                                ))}
                                {row.labels.length > 3 && (
                                  <span className="rounded-full bg-slate-300 px-2 py-0.5 text-[0.7rem] text-slate-700">
                                    +{row.labels.length - 3}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                        <td className={CELL}>
                          {row.severity ? (
                            <span className={`${PILL} ${severityClass(row.severity)}`}>{row.severity}</span>
                          ) : (
                            <span className={EMPTY}>N/A</span>
                          )}
                        </td>
                        <td className={CELL}>{row.service || <span className={EMPTY}>N/A</span>}</td>
                        {showMissing && (
                          <td className={CELL}>
                            {descriptionSynced ? (
                              <Badges items={row.missing_description} />
                            ) : (
                              <span className={EMPTY} title="Descriptions are not synced from Jira yet">
                                Not synced
                              </span>
                            )}
                          </td>
                        )}
                        {canEditRows && <td className={CELL}>{rowActions(row)}</td>}
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
            <span>
              Page {page} of {lastPage}
            </span>
            <div className="flex gap-1">
              <button type="button" className={`${pageBtn} border-slate-300 bg-white`} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
                ‹
              </button>
              {pages.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onPageChange(p)}
                  className={`${pageBtn} ${p === page ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-white"}`}
                >
                  {p}
                </button>
              ))}
              <button type="button" className={`${pageBtn} border-slate-300 bg-white`} disabled={page >= lastPage} onClick={() => onPageChange(page + 1)}>
                ›
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
