import { prisma } from "@/lib/db";
import { loadJiraUsers, parsePerson } from "./issues";

// PRD §10.2 companion job `performance:audit-data-integrity` — a read-only
// report over the latest snapshot per issue in jira_table_history, flagging the
// gaps that silently degrade reads: missing status_category (§6.5 live/history
// classification leans on it), missing chart_time_in_status (§6.11 in-progress
// duration), and person fields that don't resolve to a jira_user (§12 renders
// those null). Changes nothing; surfaces what a sync/backfill should repair.

const IN_CHUNK = 400; // keep `id IN (...)` under bind-variable limits
const SAMPLE_CAP = 20; // enough issue keys to investigate without a huge payload

const PERSON_FIELDS = [
  "assignee",
  "engineerAssignee",
  "testerAssignee",
  "owner",
  "reporter",
] as const;
type PersonField = (typeof PERSON_FIELDS)[number];

export type IntegrityReport = {
  totalIssues: number;
  missingStatusCategory: { count: number; sample: string[] };
  missingChartTimeInStatus: { count: number; sample: string[] };
  unresolvedPersons: {
    issueCount: number; // issues with ≥1 person field that doesn't resolve
    byField: Record<PersonField, number>;
    sample: string[];
  };
  generatedAt: string;
};

export async function auditDataIntegrity(): Promise<IntegrityReport> {
  // Same resolution the history read path uses (issues.ts): a person resolves
  // when its accountId or (case-insensitive) name maps to a live jira_user.
  const users = await loadJiraUsers();
  const accountIds = new Set(users.filter((u) => u.jiraAccountId).map((u) => u.jiraAccountId!));
  const names = new Set(users.map((u) => u.name.toLowerCase()));
  const resolves = (raw: string | null): boolean => {
    const p = parsePerson(raw);
    if (!p) return true; // absent field — nothing to resolve, not a defect
    if (p.accountId && accountIds.has(p.accountId)) return true;
    if (p.name && names.has(p.name.toLowerCase())) return true;
    return false;
  };

  // latest snapshot per issue key — the same MAX(id) GROUP BY issuekey idiom the
  // reads and retention pruning use.
  const maxIds = await prisma.jiraTableHistory.groupBy({
    by: ["issuekey"],
    _max: { id: true },
  });
  const ids = maxIds.map((m) => m._max.id).filter((v): v is number => v != null);

  const report: IntegrityReport = {
    totalIssues: ids.length,
    missingStatusCategory: { count: 0, sample: [] },
    missingChartTimeInStatus: { count: 0, sample: [] },
    unresolvedPersons: {
      issueCount: 0,
      byField: { assignee: 0, engineerAssignee: 0, testerAssignee: 0, owner: 0, reporter: 0 },
      sample: [],
    },
    generatedAt: new Date().toISOString(),
  };
  const sample = (arr: string[], key: string) => {
    if (arr.length < SAMPLE_CAP) arr.push(key);
  };

  for (let at = 0; at < ids.length; at += IN_CHUNK) {
    const rows = await prisma.jiraTableHistory.findMany({
      where: { id: { in: ids.slice(at, at + IN_CHUNK) } },
      select: {
        issuekey: true,
        statusCategory: true,
        chartTimeInStatus: true,
        assignee: true,
        engineerAssignee: true,
        testerAssignee: true,
        owner: true,
        reporter: true,
      },
    });
    for (const r of rows) {
      if (!r.statusCategory?.trim()) {
        report.missingStatusCategory.count++;
        sample(report.missingStatusCategory.sample, r.issuekey);
      }
      if (!r.chartTimeInStatus?.trim()) {
        report.missingChartTimeInStatus.count++;
        sample(report.missingChartTimeInStatus.sample, r.issuekey);
      }
      let anyUnresolved = false;
      for (const field of PERSON_FIELDS) {
        if (!resolves(r[field])) {
          report.unresolvedPersons.byField[field]++;
          anyUnresolved = true;
        }
      }
      if (anyUnresolved) {
        report.unresolvedPersons.issueCount++;
        sample(report.unresolvedPersons.sample, r.issuekey);
      }
    }
  }
  return report;
}
