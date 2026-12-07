import { prisma } from "@/lib/db";

const IN_CHUNK = 400; // matches sync.ts's Postgres `IN` list chunk size

export type ScheduleLink = {
  from: string;
  to: string;
  type: string;
  fromLabel: string;
  toLabel: string;
};

/**
 * Loads every jira_issue_links row touching any of `issueKeys`, including
 * edges where only one endpoint is in `issueKeys` — so a visible task can
 * still show a "linked elsewhere" stub for a counterpart outside the current
 * schedule window.
 */
export async function loadScheduleLinks(issueKeys: string[]): Promise<ScheduleLink[]> {
  if (issueKeys.length === 0) return [];
  const seen = new Set<string>();
  const out: ScheduleLink[] = [];
  for (let at = 0; at < issueKeys.length; at += IN_CHUNK) {
    const chunk = issueKeys.slice(at, at + IN_CHUNK);
    const rows = await prisma.jiraIssueLink.findMany({
      where: { OR: [{ fromKey: { in: chunk } }, { toKey: { in: chunk } }] },
      select: { fromKey: true, toKey: true, linkType: true, outwardLabel: true, inwardLabel: true },
    });
    for (const row of rows) {
      const key = `${row.fromKey}\0${row.toKey}\0${row.linkType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        from: row.fromKey,
        to: row.toKey,
        type: row.linkType,
        fromLabel: row.outwardLabel,
        toLabel: row.inwardLabel,
      });
    }
  }
  return out;
}
