import type { Prisma } from "@prisma/client";
import { syncDb } from "@/lib/db";
import type { Coverage } from "./jiraChangelog";
import { eventsFromHistories, type EventSource, type FieldIds } from "./historyEvents";
import type { ChangelogHistory } from "./sprintHistory";

// Stage 3B-2: idempotent persistence of one issue's changelog events and its coverage.
//  - Events are INSERT ... ON CONFLICT DO NOTHING on Jira's own ids: a replay changes nothing, including captured_at.
//  - Nothing is ever deleted here. A later read that returns FEWER histories than an earlier one cannot remove what was stored.
//  - Coverage only moves forward: a worse result (a transient failure after a complete read) never replaces a better one.

type Tx = Prisma.TransactionClient;
export type IssueHistoryInput = {
  jiraIssueId: string;
  issueKey: string;
  projectKey: string | null;
  histories: ChangelogHistory[];
  total: number | null;
  coverage: Coverage;
  error: string | null;
  source?: EventSource;
};
export type StoreCounts = { sprintEventsNew: number; fieldEventsNew: number; skippedHistories: number; coverageWritten: boolean };

export async function writeIssueHistory(tx: Tx, input: IssueHistoryInput, ids: FieldIds, now: Date): Promise<StoreCounts> {
  const source = input.source ?? "changelog_endpoint";
  const ev = eventsFromHistories(input.histories, ids);
  await tx.$executeRaw`
    INSERT INTO jira_issue_identity (jira_issue_id, issue_key, project_key, first_seen_at, last_seen_at)
    VALUES (${input.jiraIssueId}::bigint, ${input.issueKey}, ${input.projectKey}, ${now}, ${now})
    ON CONFLICT (jira_issue_id) DO UPDATE SET issue_key = EXCLUDED.issue_key, last_seen_at = EXCLUDED.last_seen_at`;

  let sprintEventsNew = 0;
  if (ev.sprint.length > 0) {
    const rows = ev.sprint.map((e) => ({ h: e.historyId, s: e.sprintId, a: e.action, at: e.at }));
    sprintEventsNew = await tx.$executeRaw`
      INSERT INTO jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source, captured_at)
      SELECT ${input.jiraIssueId}::bigint, t.s, t.h::bigint, t.a, t.at::timestamptz, ${source}, ${now}
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(h text, s int, a text, at text)
      ON CONFLICT (jira_issue_id, history_id, jira_sprint_id, action) DO NOTHING`;
  }
  let fieldEventsNew = 0;
  if (ev.fields.length > 0) {
    const rows = ev.fields.map((e) => ({ h: e.historyId, i: e.itemIndex, k: e.fieldKey, f: e.from, t: e.to, at: e.at }));
    fieldEventsNew = await tx.$executeRaw`
      INSERT INTO jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source, captured_at)
      SELECT ${input.jiraIssueId}::bigint, t.h::bigint, t.i, t.k, t.f, t.t, t.at::timestamptz, ${source}, ${now}
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(h text, i int, k text, f text, t text, at text)
      ON CONFLICT (jira_issue_id, history_id, item_index, field_key) DO NOTHING`;
  }

  // Histories we could not key (no numeric id / bad date) mean the stored set is not the whole history, whatever Jira's total says.
  const coverage: Coverage = ev.skippedHistories > 0 && input.coverage === "complete" ? "partial" : input.coverage;
  const err = ev.skippedHistories > 0 ? `${ev.skippedHistories} histories could not be stored (no numeric id or date)${input.error ? "; " + input.error : ""}` : input.error;
  const written = await tx.$executeRaw`
    INSERT INTO jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source, last_error, captured_at)
    VALUES (${input.jiraIssueId}::bigint, ${coverage}, ${input.total}, ${input.histories.length}, ${source}, ${err}, ${now})
    ON CONFLICT (jira_issue_id) DO UPDATE SET status = EXCLUDED.status, histories_total = EXCLUDED.histories_total,
      histories_fetched = EXCLUDED.histories_fetched, source = EXCLUDED.source, last_error = EXCLUDED.last_error, captured_at = EXCLUDED.captured_at
    WHERE (CASE EXCLUDED.status WHEN 'complete' THEN 2 WHEN 'partial' THEN 1 ELSE 0 END)
        >= (CASE jira_issue_history_coverage.status WHEN 'complete' THEN 2 WHEN 'partial' THEN 1 ELSE 0 END)`;
  return { sprintEventsNew, fieldEventsNew, skippedHistories: ev.skippedHistories, coverageWritten: written > 0 };
}

export const storeIssueHistory = (input: IssueHistoryInput, ids: FieldIds, now = new Date()) => syncDb().$transaction((tx) => writeIssueHistory(tx, input, ids, now));
