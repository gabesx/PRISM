import { prisma } from "@/lib/db";

/**
 * Detects rows that came from the sample dataset in prisma/seed.ts (AL-1001..1003, projects "Allofresh Core"/"Allofresh Logistics", people
 * acc-001..acc-005). Those sample keys collide with real Jira issues of the AL project; a whole-table Backfill rebuilds a jira_issues row from
 * any leftover sample snapshot, mixing demo content with the real issue (the 2026-11-17 AL-1002 incident).
 *
 * READ-ONLY and NOT wired into the Backfill: it is the check an operator (or a future Backfill pre-flight) runs to see the contamination BEFORE it
 * is rebuilt. It never writes.
 */
export const DEMO_PROJECT_NAMES = ["Allofresh Core", "Allofresh Logistics"] as const;
/** Sample account ids are acc-001..acc-005; real Jira account ids are long opaque strings, so this pattern does not match them. */
export const DEMO_ACCOUNT_REGEX = '"acc-00[0-9]"';

export type DemoSeedFinding = {
  issueKey: string;
  /** where the demo marker was found */
  source: "snapshot" | "issue";
  reasons: string[];
  /** a real Jira id is recorded for this key in jira_issue_identity: the sample key collides with a real issue */
  collidesWithRealIdentity: boolean;
  jiraIssueId: string | null;
};

type Row = { issueKey: string; reasons: string[]; jiraIssueId: bigint | null };

/** `keyLike` (SQL LIKE, e.g. 'AL-%') limits the scan; default is the whole table. */
export async function findDemoSeedRows(opts: { keyLike?: string } = {}): Promise<DemoSeedFinding[]> {
  const like = opts.keyLike ?? "%";
  const snapshots = await prisma.$queryRaw<Row[]>`
    SELECT h.issuekey AS "issueKey",
      array_remove(ARRAY[
        CASE WHEN h.project = ANY(${[...DEMO_PROJECT_NAMES]}::text[]) THEN 'demo project name: ' || h.project END,
        CASE WHEN COALESCE(h.assignee,'') || COALESCE(h.engineer_assignee,'') || COALESCE(h.tester_assignee,'') || COALESCE(h.owner,'') ~ ${DEMO_ACCOUNT_REGEX}
             THEN 'demo account id (acc-00x)' END
      ], NULL) AS reasons,
      (SELECT ii.jira_issue_id FROM jira_issue_identity ii WHERE ii.issue_key = h.issuekey ORDER BY ii.last_seen_at DESC LIMIT 1) AS "jiraIssueId"
    FROM jira_table_history h
    WHERE h.issuekey LIKE ${like}
      AND (h.project = ANY(${[...DEMO_PROJECT_NAMES]}::text[])
           OR COALESCE(h.assignee,'') || COALESCE(h.engineer_assignee,'') || COALESCE(h.tester_assignee,'') || COALESCE(h.owner,'') ~ ${DEMO_ACCOUNT_REGEX})`;
  const issues = await prisma.$queryRaw<Row[]>`
    SELECT i.issue_key AS "issueKey",
      array_remove(ARRAY[
        CASE WHEN p.name = ANY(${[...DEMO_PROJECT_NAMES]}::text[]) THEN 'demo project name: ' || p.name END,
        CASE WHEN u.jira_account_id ~ '^acc-00[0-9]$' THEN 'assigned to demo person ' || u.jira_account_id END
      ], NULL) AS reasons,
      (SELECT ii.jira_issue_id FROM jira_issue_identity ii WHERE ii.issue_key = i.issue_key ORDER BY ii.last_seen_at DESC LIMIT 1) AS "jiraIssueId"
    FROM jira_issues i
      LEFT JOIN jira_projects p ON p.id = i.project_id
      LEFT JOIN jira_users u ON u.id = i.assignee_id
    WHERE i.issue_key LIKE ${like}
      AND (p.name = ANY(${[...DEMO_PROJECT_NAMES]}::text[]) OR u.jira_account_id ~ '^acc-00[0-9]$')`;
  const out: DemoSeedFinding[] = [];
  for (const [source, rows] of [["snapshot", snapshots], ["issue", issues]] as const) {
    for (const r of rows) {
      out.push({ issueKey: r.issueKey, source, reasons: r.reasons, collidesWithRealIdentity: r.jiraIssueId != null, jiraIssueId: r.jiraIssueId == null ? null : String(r.jiraIssueId) });
    }
  }
  return out.sort((a, b) => (a.issueKey < b.issueKey ? -1 : a.issueKey > b.issueKey ? 1 : a.source < b.source ? -1 : 1));
}
