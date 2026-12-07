import { prisma } from "@/lib/db";
import { splitLabels } from "./issues";
import { DESCRIPTION_PREVIEW_CHARS } from "./adf";
import { deletionMarkers } from "./deletionAdmin";
import { isTestExecutionLink, type TrackerDescriptionState, type TrackerLinkedIssue, type TrackerRow } from "./qaTracker";

const IN_CHUNK = 400; // matches sync.ts's Postgres `IN` list chunk size
const JAKARTA = "+07:00"; // APP_TIMEZONE default; year buckets follow the Jira team's calendar

function yearRange(year: number | "all"): { gte: Date; lt: Date } | undefined {
  if (year === "all") return undefined;
  return { gte: new Date(`${year}-01-01T00:00:00${JAKARTA}`), lt: new Date(`${year + 1}-01-01T00:00:00${JAKARTA}`) };
}

const jakartaYear = (d: Date): number =>
  Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric" }).format(d));

/** Every link touching `issueKeys`, as the counterpart key + type seen from each issue. */
async function linkedIssuesByKey(issueKeys: string[]): Promise<Map<string, TrackerLinkedIssue[]>> {
  const wanted = new Set(issueKeys);
  const out = new Map<string, TrackerLinkedIssue[]>();
  const push = (key: string, entry: TrackerLinkedIssue) => {
    const list = out.get(key) ?? [];
    list.push(entry);
    out.set(key, list);
  };
  for (let at = 0; at < issueKeys.length; at += IN_CHUNK) {
    const chunk = issueKeys.slice(at, at + IN_CHUNK);
    const links = await prisma.jiraIssueLink.findMany({
      where: { OR: [{ fromKey: { in: chunk } }, { toKey: { in: chunk } }] },
      select: { fromKey: true, toKey: true, linkType: true, outwardLabel: true, inwardLabel: true },
    });
    for (const l of links) {
      const testExecution = isTestExecutionLink(l);
      // An edge where both ends are in the window is returned by two chunks at most; dedupe below.
      if (wanted.has(l.fromKey)) push(l.fromKey, { key: l.toKey, type: l.linkType, testExecution });
      if (wanted.has(l.toKey)) push(l.toKey, { key: l.fromKey, type: l.linkType, testExecution });
    }
  }
  for (const [key, list] of out) {
    const seen = new Set<string>();
    out.set(
      key,
      list.filter((e) => {
        const id = `${e.key}\0${e.type}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
    );
  }
  return out;
}

type DescriptionInfo = { state: TrackerDescriptionState; preview: string | null; length: number };

/**
 * Description preview + state per issue, computed in SQL so a full description (potentially tens of KB) is never read into the
 * list. NULL in jira_issues = not synced; "" = Jira has no description.
 */
async function descriptionInfoByKey(issueKeys: string[]): Promise<Map<string, DescriptionInfo>> {
  const out = new Map<string, DescriptionInfo>();
  for (let at = 0; at < issueKeys.length; at += IN_CHUNK) {
    const chunk = issueKeys.slice(at, at + IN_CHUNK);
    const rows = await prisma.$queryRaw<{ issue_key: string; len: number | null; preview: string | null }[]>`
      select issue_key, char_length(description) as len, left(description, ${DESCRIPTION_PREVIEW_CHARS}::int) as preview
      from jira_issues where issue_key = any(${chunk}::text[]) and deleted_at is null`;
    for (const r of rows) out.set(r.issue_key, descriptionInfo(r.len, r.preview));
  }
  return out;
}

export function descriptionInfo(len: number | null, preview: string | null): DescriptionInfo {
  if (len == null) return { state: "not_synced", preview: null, length: 0 };
  const length = Number(len);
  return length === 0 ? { state: "empty", preview: null, length: 0 } : { state: "synced", preview, length };
}

/** Bugs + defects created in `year`, with the fields the tracker checks. */
export type TrackerScope = "active" | "deleted" | "candidates";

/**
 * `active` (default): everything not marked deleted (this still includes "potentially deleted" candidates: they stay active until an
 * administrator decides). `deleted`: issues marked deleted (jira_deleted_at set), kept for historical review. `candidates`: issues Jira
 * reported missing that no one has confirmed yet (jira_missing_since set, jira_deleted_at null). `deletedAt` (archived orphans) is
 * excluded from all of them, as before.
 */
export async function loadTrackerRows(
  year: number | "all",
  bugTypes: string[],
  defectTypes: string[],
  scope: TrackerScope = "active"
): Promise<TrackerRow[]> {
  const createdDate = yearRange(year);
  const issues = await prisma.jiraIssue.findMany({
    where: {
      deletedAt: null,
      jiraDeletedAt: scope === "deleted" ? { not: null } : null,
      ...(scope === "candidates" ? { jiraMissingSince: { not: null } } : {}),
      issueType: { name: { in: [...bugTypes, ...defectTypes] } },
      ...(createdDate ? { createdDate } : {}),
    },
    select: {
      issueKey: true,
      summary: true,
      createdDate: true,
      resolutionDate: true,
      parentKey: true,
      parentSummary: true,
      labels: true,
      project: { select: { projectKey: true } },
      issueType: { select: { name: true } },
      status: { select: { name: true } },
      severity: { select: { name: true } },
      service: { select: { name: true } },
      reporter: { select: { name: true } },
      assignee: { select: { name: true } },
      jiraDeletedAt: true,
      jiraMovedToKey: true,
      jiraVerifiedAt: true,
      jiraMissingSince: true,
      owner: { select: { name: true } },
      tester: { select: { name: true } },
    },
  });
  const keys = issues.map((i) => i.issueKey);
  const [linked, descriptions, markers] = await Promise.all([
    linkedIssuesByKey(keys),
    descriptionInfoByKey(keys),
    scope === "deleted" ? deletionMarkers(keys) : Promise.resolve(new Map<string, { name: string; at: Date }>()),
  ]);
  const bugSet = new Set(bugTypes);
  return issues.map((i) => {
    const issueType = i.issueType?.name ?? "";
    const linkedIssues = linked.get(i.issueKey) ?? [];
    const desc = descriptions.get(i.issueKey) ?? descriptionInfo(null, null);
    return {
      key: i.issueKey,
      project: i.project?.projectKey ?? "—",
      summary: i.summary ?? "",
      issueType,
      kind: bugSet.has(issueType) ? "bug" : "defect",
      status: i.status?.name ?? null,
      parentKey: i.parentKey,
      parentSummary: i.parentSummary,
      severity: i.severity?.name ?? null,
      service: i.service?.name ?? null,
      reporter: i.reporter?.name ?? null,
      assignee: i.assignee?.name ?? null,
      jiraDeletedAt: i.jiraDeletedAt ? i.jiraDeletedAt.toISOString() : null,
      jiraMovedToKey: i.jiraMovedToKey ?? null,
      jiraVerifiedAt: i.jiraVerifiedAt ? i.jiraVerifiedAt.toISOString() : null,
      jiraMissingSince: i.jiraMissingSince ? i.jiraMissingSince.toISOString() : null,
      deletedBy: scope === "deleted" ? markers.get(i.issueKey)?.name ?? "System" : null,
      owner: i.owner?.name ?? i.tester?.name ?? null,
      labels: splitLabels(i.labels),
      description: desc.preview,
      descriptionState: desc.state,
      descriptionLength: desc.length,
      linkedIssues,
      hasTestExecution: linkedIssues.some((l) => l.testExecution),
      createdDate: i.createdDate ? i.createdDate.toISOString() : null,
      endDate: i.resolutionDate ? i.resolutionDate.toISOString() : null,
      createdYear: i.createdDate ? jakartaYear(i.createdDate) : null,
    };
  });
}

/** Earliest creation year across bugs/defects — bounds the Year filter. */
export async function earliestTrackerYear(bugTypes: string[], defectTypes: string[]): Promise<number | null> {
  const agg = await prisma.jiraIssue.aggregate({
    where: { deletedAt: null, jiraDeletedAt: null, issueType: { name: { in: [...bugTypes, ...defectTypes] } } },
    _min: { createdDate: true },
  });
  return agg._min.createdDate ? jakartaYear(agg._min.createdDate) : null;
}

export type TrackerDescriptionDetail = { state: TrackerDescriptionState; description: string };

/**
 * Full description of ONE tracker issue (a bug/defect, same scope as the list), for the expand action.
 * Returns null when the issue is not a tracked, live bug/defect — the endpoint answers 404, so it cannot be used to read arbitrary issues.
 */
export async function loadTrackerDescription(
  issueKey: string,
  bugTypes: string[],
  defectTypes: string[]
): Promise<TrackerDescriptionDetail | null> {
  const issue = await prisma.jiraIssue.findFirst({
    where: { issueKey, deletedAt: null, issueType: { name: { in: [...bugTypes, ...defectTypes] } } },
    select: { description: true },
  });
  // No jiraDeletedAt filter on purpose: the Deleted Issues tab shows (and expands) the description of a deleted issue for review.
  if (!issue) return null;
  if (issue.description == null) return { state: "not_synced", description: "" };
  return issue.description === "" ? { state: "empty", description: "" } : { state: "synced", description: issue.description };
}
