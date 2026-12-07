// TEST ORACLE ONLY. A verbatim copy of runBackfillFromHistory as it was before the bounded-memory rewrite (main @ ea5313a), kept so a test can
// run the old and the new implementation on identical fixtures and compare the star schema they produce, and show the old one's memory growth.
// Nothing in the app imports this file.
import { syncDb } from "@/lib/db";
import { mapPooled } from "@/lib/dbPool";
import { bumpCacheVersion, getCacheVersion } from "@/lib/settings";
import { getPerfConfig, type PerfConfig } from "@/lib/performance/config";
import { parseChartTimeInStatus } from "@/lib/performance/issues";
import type { Prisma } from "@prisma/client";

// Typed columns only — raw_payload (the full Jira JSON blob) rides along on
// an unfiltered findMany and is never read by anything below.
const HISTORY_SELECT = {
  issuekey: true,
  summary: true,
  createdDate: true,
  updatedDate: true,
  resolvedDate: true,
  issuetype: true,
  status: true,
  priority: true,
  severity: true,
  project: true,
  service: true,
  parent: true,
  parentSummary: true,
  parentType: true,
  labels: true,
  storyPoints: true,
  storyPointEstimate: true,
  assignee: true,
  engineerAssignee: true,
  testerAssignee: true,
  owner: true,
  reporter: true,
  sprint: true,
  sprintCountRaw: true,
  chartTimeInStatus: true,
} satisfies Prisma.JiraTableHistorySelect;

type JiraTableHistory = Prisma.JiraTableHistoryGetPayload<{ select: typeof HISTORY_SELECT }>;

type Person = { accountId: string | null; name: string | null };

// Person fields in raw history are either a plain display name or a JSON blob
// with accountId/displayName (PRD §10.2 "parse accountId out of JSON blobs").
function parsePerson(raw: string | null): Person | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const obj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (obj && typeof obj === "object") {
        return {
          accountId: obj.accountId ?? obj.account_id ?? null,
          name: obj.displayName ?? obj.display_name ?? obj.name ?? null,
        };
      }
    } catch {
      // not JSON after all — treat as a plain name
    }
  }
  return { accountId: null, name: trimmed };
}

// PRD §10.2 — sprint_count from the raw sprint field; fallback 1 when a sprint name exists.
function sprintCount(row: JiraTableHistory): number {
  if (row.sprintCountRaw) {
    const n = Number(row.sprintCountRaw);
    if (Number.isInteger(n) && n > 0) return n;
    try {
      const parsed = JSON.parse(row.sprintCountRaw);
      if (Array.isArray(parsed)) return parsed.length;
    } catch {
      // fall through
    }
  }
  if (row.sprint) {
    const parts = row.sprint.split(",").map((s) => s.trim()).filter(Boolean);
    return Math.max(parts.length, 1);
  }
  return 0;
}

// Sum in-progress seconds out of a chart_time_in_status payload — shared
// §6.11 parser (JSON shapes + Jira's encoded string via the status-ref map).
function parseInProgressSeconds(
  raw: string | null,
  cfg: PerfConfig,
  statusNameByRefId: Map<string, string>
): bigint | null {
  const seconds = parseChartTimeInStatus(raw, cfg, statusNameByRefId);
  return seconds != null ? BigInt(seconds) : null;
}

async function upsertDimension(
  table: "jiraProject" | "jiraIssueType" | "jiraStatus" | "jiraPriority" | "jiraSeverity" | "jiraService",
  name: string | null,
  extra?: { projectKey?: string }
): Promise<number | null> {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;

  if (table === "jiraProject") {
    const key = extra?.projectKey ?? trimmed;
    const row = await syncDb().jiraProject.upsert({
      where: { projectKey: key },
      update: { name: trimmed, deletedAt: null },
      create: { projectKey: key, name: trimmed },
    });
    return row.id;
  }
  const args = {
    where: { name: trimmed },
    update: { deletedAt: null },
    create: { name: trimmed },
  };
  const row =
    table === "jiraIssueType"
      ? await syncDb().jiraIssueType.upsert(args)
      : table === "jiraStatus"
        ? await syncDb().jiraStatus.upsert(args)
        : table === "jiraSeverity"
          ? await syncDb().jiraSeverity.upsert(args)
          : table === "jiraService"
            ? await syncDb().jiraService.upsert(args)
            : await syncDb().jiraPriority.upsert(args);
  return row.id;
}

async function upsertJiraUser(person: Person | null): Promise<number | null> {
  if (!person || (!person.accountId && !person.name)) return null;
  if (person.accountId) {
    const row = await syncDb().jiraUser.upsert({
      where: { jiraAccountId: person.accountId },
      update: { name: person.name ?? undefined, deletedAt: null },
      create: { jiraAccountId: person.accountId, name: person.name ?? person.accountId },
    });
    return row.id;
  }
  const existing = await syncDb().jiraUser.findFirst({
    where: { name: person.name!, deletedAt: null },
  });
  if (existing) return existing.id;
  const row = await syncDb().jiraUser.create({ data: { name: person.name! } });
  return row.id;
}

export type BackfillResult = {
  issuesProcessed: number;
  /** issues actually written (differed from the star schema) */
  issuesWritten: number;
  usersUpserted: number;
  /** reset only: live issues soft-deleted because they left raw history */
  issuesArchived?: number;
  /** reset only: dimension rows soft-deleted because no live issue references them */
  dimensionsArchived?: number;
};

const RESET_CHUNK = 400; // keep `issueKey IN (...)` under bind-variable limits

/**
 * `--reset` orphan purge (PRD §10.2). Identity-preserving by design: soft-delete
 * live jira_issue rows that no longer appear in raw history, plus non-identity
 * dimension rows nothing live references. jira_user (its ids anchor the §2.4
 * visibility scopes) and jira_status (its jira_reference_id drives §6.5/§6.11)
 * are deliberately left untouched. Soft-delete, not truncate — reversible, and
 * reads already filter `deletedAt: null`.
 */
async function archiveOrphans(
  latestKeys: Set<string>,
  existingIssues: { issueKey: string; deletedAt: Date | null }[]
): Promise<{ issuesArchived: number; dimensionsArchived: number }> {
  const now = new Date();

  // 1. Facts: live issues absent from the current raw-history snapshot set.
  const orphanKeys = existingIssues
    .filter((i) => i.deletedAt === null && !latestKeys.has(i.issueKey))
    .map((i) => i.issueKey);
  let issuesArchived = 0;
  for (let at = 0; at < orphanKeys.length; at += RESET_CHUNK) {
    const res = await syncDb().jiraIssue.updateMany({
      where: { issueKey: { in: orphanKeys.slice(at, at + RESET_CHUNK) }, deletedAt: null },
      data: { deletedAt: now },
    });
    issuesArchived += res.count;
  }

  // 2. Dimensions: whatever no live issue points at anymore (users/statuses excluded).
  const live = await syncDb().jiraIssue.findMany({
    where: { deletedAt: null },
    select: { projectId: true, issueTypeId: true, priorityId: true, severityId: true, serviceId: true },
  });
  const used = {
    project: new Set<number>(),
    issueType: new Set<number>(),
    priority: new Set<number>(),
    severity: new Set<number>(),
    service: new Set<number>(),
  };
  for (const i of live) {
    if (i.projectId != null) used.project.add(i.projectId);
    if (i.issueTypeId != null) used.issueType.add(i.issueTypeId);
    if (i.priorityId != null) used.priority.add(i.priorityId);
    if (i.severityId != null) used.severity.add(i.severityId);
    if (i.serviceId != null) used.service.add(i.serviceId);
  }
  const [p, t, pr, sev, svc] = await Promise.all([
    syncDb().jiraProject.updateMany({ where: { deletedAt: null, id: { notIn: [...used.project] } }, data: { deletedAt: now } }),
    syncDb().jiraIssueType.updateMany({ where: { deletedAt: null, id: { notIn: [...used.issueType] } }, data: { deletedAt: now } }),
    syncDb().jiraPriority.updateMany({ where: { deletedAt: null, id: { notIn: [...used.priority] } }, data: { deletedAt: now } }),
    syncDb().jiraSeverity.updateMany({ where: { deletedAt: null, id: { notIn: [...used.severity] } }, data: { deletedAt: now } }),
    syncDb().jiraService.updateMany({ where: { deletedAt: null, id: { notIn: [...used.service] } }, data: { deletedAt: now } }),
  ]);
  const dimensionsArchived = p.count + t.count + pr.count + sev.count + svc.count;

  return { issuesArchived, dimensionsArchived };
}

type IssueData = {
  summary: string | null;
  createdDate: Date | null;
  updatedDate: Date | null;
  resolutionDate: Date | null;
  projectId: number | null;
  issueTypeId: number | null;
  statusId: number | null;
  priorityId: number | null;
  severityId: number | null;
  serviceId: number | null;
  assigneeId: number | null;
  engineerId: number | null;
  testerId: number | null;
  ownerId: number | null;
  reporterId: number | null;
  storyPoint: number | null;
  estimatedStoryPoint: number | null;
  sprintCount: number;
  inProgressDurationSeconds: bigint | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  labels: string | null;
};

const time = (d: Date | null) => d?.getTime() ?? null;

const READ_CHUNK = 400; // keep `issuekey IN (...)` under bind-variable limits

/** Every history row for the given keys (chunked) — dedup to the latest per key happens by the caller. */
async function findHistoryRowsForKeys(keys: string[]): Promise<JiraTableHistory[]> {
  const out: JiraTableHistory[] = [];
  for (let at = 0; at < keys.length; at += READ_CHUNK) {
    const chunk = keys.slice(at, at + READ_CHUNK);
    out.push(
      ...(await syncDb().jiraTableHistory.findMany({
        where: { issuekey: { in: chunk } },
        orderBy: { syncedAt: "asc" },
        select: HISTORY_SELECT,
      }))
    );
  }
  return out;
}

/** Star-schema rows for the given keys (chunked) — the diff-against set for a scoped run. */
async function findIssuesForKeys(keys: string[]) {
  const out: Awaited<ReturnType<ReturnType<typeof syncDb>["jiraIssue"]["findMany"]>> = [];
  for (let at = 0; at < keys.length; at += READ_CHUNK) {
    const chunk = keys.slice(at, at + READ_CHUNK);
    out.push(...(await syncDb().jiraIssue.findMany({ where: { issueKey: { in: chunk } } })));
  }
  return out;
}

function issueUnchanged(
  existing: IssueData & { deletedAt: Date | null },
  next: IssueData
): boolean {
  return (
    existing.deletedAt === null &&
    existing.summary === next.summary &&
    time(existing.createdDate) === time(next.createdDate) &&
    time(existing.updatedDate) === time(next.updatedDate) &&
    time(existing.resolutionDate) === time(next.resolutionDate) &&
    existing.projectId === next.projectId &&
    existing.issueTypeId === next.issueTypeId &&
    existing.statusId === next.statusId &&
    existing.priorityId === next.priorityId &&
    existing.severityId === next.severityId &&
    existing.serviceId === next.serviceId &&
    existing.parentKey === next.parentKey &&
    existing.parentSummary === next.parentSummary &&
    existing.parentType === next.parentType &&
    existing.labels === next.labels &&
    existing.assigneeId === next.assigneeId &&
    existing.engineerId === next.engineerId &&
    existing.testerId === next.testerId &&
    existing.ownerId === next.ownerId &&
    existing.reporterId === next.reporterId &&
    existing.storyPoint === next.storyPoint &&
    existing.estimatedStoryPoint === next.estimatedStoryPoint &&
    existing.sprintCount === next.sprintCount &&
    (existing.inProgressDurationSeconds ?? null) === (next.inProgressDurationSeconds ?? null)
  );
}

/**
 * PRD §10.2 — rebuild the star schema from the latest raw_history snapshot
 * per issue_key, then flush the performance cache.
 *
 * Serverless-safe: dimension/person upserts are memoized per distinct value
 * (dozens of queries instead of 8 per issue), and issues identical to the
 * star schema are skipped entirely — so a routine run after an incremental
 * sync touches only the handful of rows that actually changed.
 *
 * `issueKeys` scopes both reads to just those issues instead of the whole
 * table — the routine post-sync call passes the keys the sync just touched,
 * since a rebuild only ever needs to look at what changed. `--reset` always
 * reads everything regardless (it must see every live issue to find orphans),
 * and an unscoped manual call (web/CLI, no `issueKeys`) keeps the old
 * full-table behavior too, since there's no specific changed-key list to scope to.
 */
export async function runLegacyBackfillFromHistory(
  actorUserId: number | null,
  opts: { reset?: boolean; issueKeys?: string[] } = {}
): Promise<BackfillResult> {
  const cfg = await getPerfConfig();
  const scoped = !opts.reset && opts.issueKeys !== undefined;
  const keys = opts.issueKeys ?? [];

  if (scoped && keys.length === 0) {
    return { issuesProcessed: 0, issuesWritten: 0, usersUpserted: 0 };
  }

  const [statusRows, rows, existingIssues] = await Promise.all([
    syncDb().jiraStatus.findMany({
      where: { jiraReferenceId: { not: null }, deletedAt: null },
      select: { jiraReferenceId: true, name: true },
    }),
    scoped
      ? findHistoryRowsForKeys(keys)
      : syncDb().jiraTableHistory.findMany({ orderBy: { syncedAt: "asc" }, select: HISTORY_SELECT }),
    scoped ? findIssuesForKeys(keys) : syncDb().jiraIssue.findMany(),
  ]);
  const statusNameByRefId = new Map(statusRows.map((s) => [s.jiraReferenceId!, s.name]));
  const existingByKey = new Map(existingIssues.map((i) => [i.issueKey, i]));

  // latest snapshot per issuekey (rows are ascending, so later rows win)
  const latest = new Map<string, JiraTableHistory>();
  for (const row of rows) latest.set(row.issuekey, row);

  // memoized upserts — each distinct dimension value / person hits the DB once
  const dimCache = new Map<string, Promise<number | null>>();
  const dim = (
    table: "jiraProject" | "jiraIssueType" | "jiraStatus" | "jiraPriority" | "jiraSeverity" | "jiraService",
    name: string | null
  ): Promise<number | null> => {
    const key = `${table}:${name?.trim() ?? ""}`;
    if (!dimCache.has(key)) dimCache.set(key, upsertDimension(table, name));
    return dimCache.get(key)!;
  };
  const personCache = new Map<string, Promise<number | null>>();
  const personId = (raw: string | null): Promise<number | null> => {
    const p = parsePerson(raw);
    if (!p || (!p.accountId && !p.name)) return Promise.resolve(null);
    const key = p.accountId ?? `name:${p.name!.toLowerCase()}`;
    if (!personCache.has(key)) personCache.set(key, upsertJiraUser(p));
    return personCache.get(key)!;
  };

  const userIds = new Set<number>();
  let processed = 0;
  let written = 0;

  // Resolve dimension/person ids and diff against the star schema; collect
  // only the issues that actually need writing.
  const pending: { issueKey: string; data: IssueData }[] = [];
  for (const row of latest.values()) {
    const [projectId, issueTypeId, statusId, priorityId, severityId, serviceId, assigneeId, engineerId, testerId, ownerId, reporterId] =
      await Promise.all([
        dim("jiraProject", row.project),
        dim("jiraIssueType", row.issuetype),
        dim("jiraStatus", row.status),
        dim("jiraPriority", row.priority),
        dim("jiraSeverity", row.severity),
        dim("jiraService", row.service),
        personId(row.assignee),
        personId(row.engineerAssignee),
        personId(row.testerAssignee),
        personId(row.owner),
        personId(row.reporter),
      ]);
    for (const id of [assigneeId, engineerId, testerId, ownerId, reporterId]) {
      if (id != null) userIds.add(id);
    }

    const data: IssueData = {
      summary: row.summary,
      createdDate: row.createdDate,
      updatedDate: row.updatedDate,
      resolutionDate: row.resolvedDate,
      projectId,
      issueTypeId,
      statusId,
      priorityId,
      severityId,
      serviceId,
      assigneeId,
      engineerId,
      testerId,
      ownerId,
      reporterId,
      storyPoint: row.storyPoints,
      estimatedStoryPoint: row.storyPointEstimate,
      sprintCount: sprintCount(row),
      inProgressDurationSeconds: parseInProgressSeconds(row.chartTimeInStatus, cfg, statusNameByRefId),
      parentKey: row.parent ?? null,
      parentSummary: row.parentSummary ?? null,
      parentType: row.parentType ?? null,
      labels: row.labels ?? null,
    };
    processed++;

    const existing = existingByKey.get(row.issuekey);
    if (existing && issueUnchanged(existing, data)) continue;
    pending.push({ issueKey: row.issuekey, data });
  }

  // Distinct issue keys — safe to write in parallel, capped at the share of the
  // connection pool a background job may hold (see dbPool.ts).
  await mapPooled(pending, ({ issueKey, data }) =>
    syncDb().jiraIssue.upsert({
      where: { issueKey },
      update: { ...data, deletedAt: null },
      create: { issueKey, ...data },
    })
  );
  written = pending.length;

  // --reset: purge orphaned facts/dimensions after the rebuild, so the star
  // schema reflects exactly what raw history still holds.
  const orphans = opts.reset
    ? await archiveOrphans(new Set(latest.keys()), existingIssues)
    : null;

  // A backfill only invalidates the cache if it actually changed the star
  // schema — otherwise every routine post-sync backfill (most of them: a
  // history snapshot appends far more often than it flips a star-schema
  // field) forces every route to rebuild from Postgres for no reason.
  const version = written > 0 ? await bumpCacheVersion() : await getCacheVersion();
  await syncDb().auditLog.create({
    data: {
      userId: actorUserId,
      action: opts.reset ? "performance.backfill_reset" : "performance.backfill",
      details: JSON.stringify({
        reset: Boolean(opts.reset),
        issuesProcessed: processed,
        issuesWritten: written,
        usersUpserted: userIds.size,
        issuesArchived: orphans?.issuesArchived ?? 0,
        dimensionsArchived: orphans?.dimensionsArchived ?? 0,
        cacheVersion: version,
      }),
    },
  });

  return {
    issuesProcessed: processed,
    issuesWritten: written,
    usersUpserted: userIds.size,
    ...(orphans ?? {}),
  };
}
