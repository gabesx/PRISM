import { defaultJiraSyncStartDate } from "./dates";

export type JiraDateField = "created" | "updated" | "activity";

export const JIRA_INCREMENTAL_OVERLAP_MINUTES = 15;
/** Hobby cron is once a day. Never look back less than this on `updated`. */
export const JIRA_MIN_INCREMENTAL_DAYS = 3;
export const JIRA_MAX_INCREMENTAL_DAYS = 7;
const DAY_MS = 86_400_000;

/** JQL posted to `/rest/api/3/search/jql`. Settings preview uses this too. */
export function liveSearchJql(
  start: string,
  end: string | null,
  dateField: JiraDateField = "created"
): string {
  const range = (field: string) =>
    `${field} >= "${start}"` + (end ? ` AND ${field} <= "${end} 23:59"` : "");
  const where =
    dateField === "activity"
      ? `(${range("created")} OR ${range("updated")} OR ${range("resolutiondate")})`
      : range(dateField);
  return `${where} ORDER BY created DESC`;
}

export type JiraSyncWindow =
  | { mode: "full"; start: string }
  | { mode: "incremental"; start: string };

/** Window the scheduled cron would use right now. */
export function jiraSyncWindow(lastSyncAt: string | null, now: Date = new Date()): JiraSyncWindow {
  const lastMs = lastSyncAt ? new Date(lastSyncAt).getTime() : NaN;
  if (!Number.isFinite(lastMs)) {
    return { mode: "full", start: defaultJiraSyncStartDate(now) };
  }
  const elapsedMs = now.getTime() - lastMs;
  const overlapMs = JIRA_INCREMENTAL_OVERLAP_MINUTES * 60_000;
  const days = Math.max(
    JIRA_MIN_INCREMENTAL_DAYS,
    Math.ceil((elapsedMs + overlapMs) / DAY_MS)
  );
  if (days > JIRA_MAX_INCREMENTAL_DAYS) {
    return { mode: "full", start: defaultJiraSyncStartDate(now) };
  }
  return { mode: "incremental", start: `-${days}d` };
}

export function jiraSyncJql(window: JiraSyncWindow): string {
  return window.mode === "full"
    ? liveSearchJql(window.start, null, "created")
    : liveSearchJql(window.start, null, "updated");
}
