import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { PerfConfig } from "./config";
import { localDateStr, todayStr } from "./dates";
import { cached, type CacheOutcome } from "./cache";
import { packIssueSet, unpackIssueSet, type IssueSet } from "./issueCacheCodec";
import {
  splitLabels,
  isExcludedStatus,
  inDateScope,
  parsePerson,
  parseChartTimeInStatus,
  type NormIssue,
  type JiraUserLite,
} from "./issueHelpers";

// The pure helpers live in issueHelpers.ts (browser-safe); re-exported so every existing import of this module still resolves.
export {
  splitLabels,
  effectiveSP,
  isExcludedStatus,
  classifyStatus,
  classifyEstimation,
  isQaUser,
  issueMatchesUser,
  inDateScope,
  parsePerson,
  parseChartTimeInStatus,
} from "./issueHelpers";
export type { NormIssue, JiraUserLite } from "./issueHelpers";

// Date-only in the app timezone — deriving via UTC shifted issues created
// before 07:00 WIB into the previous day and out of period scope.
function dstr(d: Date | null): string | null {
  return d ? localDateStr(d) : null;
}

export async function loadJiraUsers(): Promise<JiraUserLite[]> {
  return prisma.jiraUser.findMany({
    where: { deletedAt: null, isActive: true },
    select: { id: true, jiraAccountId: true, name: true, role: true, level: true, tribe: true, squad: true },
    orderBy: { name: "asc" },
  });
}

// `position(... in ...)` is a plain substring test, so names with % or _ need no escaping.
function assigneeFilter(only: { accountId: string | null; name: string } | undefined) {
  if (!only) return Prisma.sql`TRUE`;
  const name = only.name.trim().toLowerCase();
  const parts = [
    ...(name ? [Prisma.sql`position(${name} in lower(assignee)) > 0`] : []),
    ...(only.accountId ? [Prisma.sql`position(lower(${only.accountId}) in lower(assignee)) > 0`] : []),
  ];
  // No name and no account id to look for: match nothing rather than everything.
  return parts.length > 0 ? Prisma.sql`(${Prisma.join(parts, " OR ")})` : Prisma.sql`FALSE`;
}

export type LoadMode = "live_jira" | "jira_table_history" | "database";

/**
 * Load normalized issues for a period. Mode precedence (PRD §1):
 * 1. live_jira — JQL against Jira when enabled and credentials configured
 *    (falls back gracefully if the call fails, per §12 resilience);
 * 2. jira_table_history — latest snapshot per issue_key, when populated;
 * 3. database — the backfilled star schema.
 * Excluded issues are kept with `excluded: true` (quality counts still see
 * them; throughput math must filter them out).
 */
export async function loadIssues(
  cfg: PerfConfig,
  start: string,
  end: string | null,
  /**
   * One person's issues only. In history mode this narrows the SQL to rows whose
   * assignee text mentions their account id or name — a superset of what
   * `resolve()` would match to them, so callers still filter by `assigneeId`.
   * The other modes ignore it and return the full set.
   */
  only?: { accountId: string | null; name: string }
): Promise<{ issues: NormIssue[]; mode: LoadMode; latestCreatedDate: string | null }> {
  // independent lookups in parallel — sequential awaits add a round-trip each
  const [users, statusRows] = await Promise.all([
    loadJiraUsers(),
    // status reference-id → name map (populated by the status sync; §6.5/§6.11)
    prisma.jiraStatus.findMany({
      where: { jiraReferenceId: { not: null }, deletedAt: null },
      select: { jiraReferenceId: true, name: true },
    }),
  ]);
  const statusNameByRefId = new Map(statusRows.map((s) => [s.jiraReferenceId!, s.name]));
  // Inverse map — lets history/live rows (which carry a status *name* but no
  // dimension reference id) satisfy the §6.5 reference-id classification rung.
  const refIdByName = new Map(statusRows.map((s) => [s.name.toLowerCase(), s.jiraReferenceId!]));
  const byAccountId = new Map(users.filter((u) => u.jiraAccountId).map((u) => [u.jiraAccountId!, u]));
  const byName = new Map(users.map((u) => [u.name.toLowerCase(), u]));
  const resolve = (raw: string | null): { id: number | null; name: string | null } => {
    const p = parsePerson(raw);
    if (!p) return { id: null, name: null };
    const match =
      (p.accountId ? byAccountId.get(p.accountId) : undefined) ??
      (p.name ? byName.get(p.name.toLowerCase()) : undefined);
    return { id: match?.id ?? null, name: match?.name ?? p.name ?? null };
  };

  if (cfg.useJiraLiveJql) {
    const { getJiraCreds, fetchLiveIssues, testJiraConnection } = await import("./jira");
    const creds = await getJiraCreds();
    if (creds) {
      try {
        // Jira answers searches as an anonymous user (200, zero rows) when the
        // token is bad — verify auth first so bad creds fall back instead.
        await testJiraConnection(creds);
        const { issues: live } = await fetchLiveIssues(creds, start, end, "activity");
        const resolveLive = (p: { accountId?: string; displayName?: string } | null) => {
          if (!p) return { id: null, name: null };
          const match =
            (p.accountId ? byAccountId.get(p.accountId) : undefined) ??
            (p.displayName ? byName.get(p.displayName.toLowerCase()) : undefined);
          return { id: match?.id ?? null, name: match?.name ?? p.displayName ?? null };
        };
        const all: NormIssue[] = live.map((r) => {
          const assignee = resolveLive(r.assignee);
          const tester = resolveLive(r.tester);
          return {
            id: null,
            issueKey: r.key,
            summary: r.summary,
            createdDate: r.created?.slice(0, 10) ?? null,
            updatedDate: r.updated?.slice(0, 10) ?? null,
            resolutionDate: r.resolutiondate?.slice(0, 10) ?? null,
            resolvedAt: r.resolutiondate,
            typeName: r.issueTypeName,
            statusName: r.statusName,
            statusCategory: r.statusCategoryKey,
            statusReferenceId: refIdByName.get(r.statusName?.toLowerCase() ?? "") ?? null,
            priorityName: r.priorityName ?? null,
            severityName: r.severityName ?? null,
            projectKey: r.projectKey,
            serviceName: r.service ?? null,
            parentKey: r.parentKey ?? null,
            parentSummary: r.parentSummary ?? null,
            parentType: r.parentType ?? null,
            labels: r.labels ?? [],
            assigneeId: assignee.id,
            testerId: tester.id,
            assigneeName: assignee.name,
            engineerName: resolveLive(r.engineer).name,
            testerName: tester.name,
            ownerName: resolveLive(r.owner).name,
            reporterName: r.reporter?.displayName ?? null,
            storyPoint: r.storyPoints,
            estimatedStoryPoint: r.storyPointEstimate,
            sprintCount: r.sprints.length,
            sprintName: r.sprints.at(-1) ?? null,
            inProgressSeconds: null,
            actualStart: r.actualStart,
            actualEnd: r.actualEnd,
            dueDate: r.dueDate?.slice(0, 10) ?? null,
            excluded: isExcludedStatus(r.statusName, cfg),
            fromHistory: false,
          };
        });
        return {
          issues: all.filter((i) => inDateScope(i, start, end)),
          mode: "live_jira",
          latestCreatedDate: null,
        };
      } catch (error) {
        console.error("Live Jira JQL failed, falling back to local data:", error);
      }
    }
  }

  if (cfg.useJiraTableHistory) {
    // Fetch only the latest snapshot per issue key that could fall in the
    // window: the `MAX(id) … GROUP BY issuekey` subquery dedups to the true
    // latest per key (same idiom retention pruning uses), and the date filter
    // trims to the period — so we transfer ~1.5k in-scope rows instead of the
    // whole ~11k-row table. The SQL window is widened ±1–2 days; the precise
    // Asia/Jakarta `inDateScope` filter below stays authoritative, so timezone
    // offset at day boundaries can never drop or add an issue.
    const e = end ?? todayStr();
    const lo = new Date(`${start}T00:00:00Z`);
    lo.setUTCDate(lo.getUTCDate() - 1);
    const hi = new Date(`${e}T00:00:00Z`);
    hi.setUTCDate(hi.getUTCDate() + 2);

    type HistRow = {
      issuekey: string;
      summary: string | null;
      createdDate: Date | null;
      updatedDate: Date | null;
      resolvedDate: Date | null;
      issuetype: string | null;
      status: string | null;
      statusCategory: string | null;
      priority: string | null;
      severity: string | null;
      project: string | null;
      service: string | null;
      parent: string | null;
      parentSummary: string | null;
      parentType: string | null;
      labels: string | null;
      storyPoints: number | null;
      storyPointEstimate: number | null;
      assignee: string | null;
      engineerAssignee: string | null;
      testerAssignee: string | null;
      owner: string | null;
      reporter: string | null;
      sprint: string | null;
      chartTimeInStatus: string | null;
      actualStart: Date | null;
      actualEnd: Date | null;
    };

    const [rows, agg] = await Promise.all([
      prisma.$queryRaw<HistRow[]>`
        SELECT issuekey, summary,
               created_date AS "createdDate", updated_date AS "updatedDate",
               resolved_date AS "resolvedDate", issuetype, status,
               status_category AS "statusCategory", priority, severity, project,
               service, parent, parent_summary AS "parentSummary",
               parent_type AS "parentType", labels,
               story_points AS "storyPoints", story_point_estimate AS "storyPointEstimate",
               assignee, engineer_assignee AS "engineerAssignee",
               tester_assignee AS "testerAssignee", owner, reporter, sprint,
               chart_time_in_status AS "chartTimeInStatus",
               actual_start AS "actualStart", actual_end AS "actualEnd"
        FROM jira_table_history
        WHERE id IN (SELECT MAX(id) FROM jira_table_history GROUP BY issuekey)
          AND (
            (created_date >= ${lo} AND created_date <= ${hi}) OR
            (updated_date >= ${lo} AND updated_date <= ${hi}) OR
            (resolved_date >= ${lo} AND resolved_date <= ${hi})
          )
          AND ${assigneeFilter(only)}
      `,
      // Global newest created date drives the semester default / data coverage,
      // independent of the (narrower) requested window.
      prisma.jiraTableHistory.aggregate({ _max: { createdDate: true } }),
    ]);

    // History mode is active whenever the table holds data, even if the window
    // itself is empty; only fall through to the star schema when it's bare.
    if (agg._max.createdDate !== null || rows.length > 0) {
      const all: NormIssue[] = rows.map((r) => {
        const assignee = resolve(r.assignee);
        const tester = resolve(r.testerAssignee);
        const statusName = r.status?.trim() || "Unknown Status";
        const sprints = r.sprint ? r.sprint.split(",").map((s) => s.trim()).filter(Boolean) : [];
        return {
          id: null,
          issueKey: r.issuekey,
          summary: r.summary,
          createdDate: dstr(r.createdDate),
          updatedDate: dstr(r.updatedDate),
          resolutionDate: dstr(r.resolvedDate),
          resolvedAt: r.resolvedDate?.toISOString() ?? null,
          typeName: r.issuetype,
          statusName,
          statusCategory: r.statusCategory,
          statusReferenceId: refIdByName.get(statusName.toLowerCase()) ?? null,
          priorityName: r.priority ?? null,
          severityName: r.severity ?? null,
          projectKey: r.project,
          serviceName: r.service ?? null,
          parentKey: r.parent ?? null,
          parentSummary: r.parentSummary ?? null,
          parentType: r.parentType ?? null,
          labels: splitLabels(r.labels),
          assigneeId: assignee.id,
          testerId: tester.id,
          assigneeName: assignee.name,
          engineerName: resolve(r.engineerAssignee).name,
          testerName: tester.name,
          ownerName: resolve(r.owner).name,
          reporterName: parsePerson(r.reporter)?.name ?? null,
          storyPoint: r.storyPoints,
          estimatedStoryPoint: r.storyPointEstimate,
          sprintCount: sprints.length > 0 ? sprints.length : 0,
          sprintName: sprints.at(-1) ?? null,
          inProgressSeconds: parseChartTimeInStatus(r.chartTimeInStatus, cfg, statusNameByRefId),
          actualStart: r.actualStart?.toISOString() ?? null,
          actualEnd: r.actualEnd?.toISOString() ?? null,
          dueDate: null,
          excluded: isExcludedStatus(statusName, cfg),
          fromHistory: true,
        };
      });
      return {
        issues: all.filter((i) => inDateScope(i, start, end)),
        mode: "jira_table_history",
        latestCreatedDate: agg._max.createdDate ? dstr(agg._max.createdDate) : null,
      };
    }
  }

  // Same widening pattern as the jira_table_history path above: the SQL
  // window is a superset (±1/±2 days, OR across all three dates), and the
  // precise `inDateScope` filter below stays authoritative, so a timezone
  // offset at day boundaries can never drop or add an issue. Only trims what
  // reaches Node — without this, a history-mode-off/empty fallback pulled
  // the entire jira_issues table (measured ~18MB) into Node on every read.
  //
  // `end ?? todayStr()` caps the upper bound even though inDateScope's
  // created-date branch is open-ended when `end` is null: a real issue's
  // createdDate can't be in the future, so nothing `inDateScope` would have
  // accepted falls outside `[start, today+2d]` in practice.
  const stEnd = end ?? todayStr();
  const stLo = new Date(`${start}T00:00:00Z`);
  stLo.setUTCDate(stLo.getUTCDate() - 1);
  const stHi = new Date(`${stEnd}T00:00:00Z`);
  stHi.setUTCDate(stHi.getUTCDate() + 2);

  const [rows, agg] = await Promise.all([
    prisma.jiraIssue.findMany({
      where: {
        deletedAt: null,
        OR: [
          { createdDate: { gte: stLo, lte: stHi } },
          { updatedDate: { gte: stLo, lte: stHi } },
          { resolutionDate: { gte: stLo, lte: stHi } },
        ],
      },
      include: {
        status: true,
        issueType: true,
        priority: true,
        severity: true,
        project: true,
        service: true,
        assignee: true,
        engineer: true,
        tester: true,
        owner: true,
        reporter: true,
      },
    }),
    // Global newest created date drives the semester default / data
    // coverage, independent of the (narrower) requested window — same
    // reason the jira_table_history branch above uses its own separate
    // aggregate rather than scanning its windowed rows: deriving it from
    // the now-filtered `rows` would silently narrow it to "latest in this
    // window" the moment the date filter above was added.
    prisma.jiraIssue.aggregate({ where: { deletedAt: null }, _max: { createdDate: true } }),
  ]);
  const latestCreated = agg._max.createdDate ? dstr(agg._max.createdDate) : null;
  const all: NormIssue[] = rows.map((r) => {
    const created = dstr(r.createdDate);
    const statusName = r.status?.name ?? "Unknown Status";
    if (!r.status) console.warn(`Issue ${r.issueKey} has no resolvable status`);
    return {
      id: r.id,
      issueKey: r.issueKey,
      summary: r.summary,
      createdDate: created,
      updatedDate: dstr(r.updatedDate),
      resolutionDate: dstr(r.resolutionDate),
      resolvedAt: r.resolutionDate?.toISOString() ?? null,
      typeName: r.issueType?.name ?? null,
      priorityName: r.priority?.name ?? null,
      severityName: r.severity?.name ?? null,
      statusName,
      statusCategory: r.status?.statusCategory ?? null,
      statusReferenceId: r.status?.jiraReferenceId ?? null,
      projectKey: r.project?.projectKey ?? null,
      serviceName: r.service?.name ?? null,
      parentKey: r.parentKey ?? null,
      parentSummary: r.parentSummary ?? null,
      parentType: r.parentType ?? null,
      labels: splitLabels(r.labels),
      assigneeId: r.assigneeId,
      testerId: r.testerId,
      assigneeName: r.assignee?.name ?? null,
      engineerName: r.engineer?.name ?? null,
      testerName: r.tester?.name ?? null,
      ownerName: r.owner?.name ?? null,
      reporterName: r.reporter?.name ?? null,
      storyPoint: r.storyPoint,
      estimatedStoryPoint: r.estimatedStoryPoint,
      sprintCount: r.sprintCount,
      sprintName: null,
      inProgressSeconds: r.inProgressDurationSeconds != null ? Number(r.inProgressDurationSeconds) : null,
      actualStart: null,
      actualEnd: null,
      dueDate: null,
      excluded: isExcludedStatus(statusName, cfg),
      fromHistory: false,
    };
  });
  return {
    issues: all.filter((i) => inDateScope(i, start, end)),
    mode: "database",
    latestCreatedDate: latestCreated,
  };
}

/**
 * Shared read behind every route that needs the full issue set for a window
 * (Team, export, leaderboard, workload, user detail, trends, quality-items,
 * the People BFF, the digest). One `(start,end)` window's Postgres/Jira read
 * is done once and shared across all of them, instead of each route's own
 * outer `cached()` re-running `loadIssues` independently — visibility,
 * search, and every other per-route shape stays a *derived* cache on top of
 * this, keyed and TTL'd however that route needs.
 */
export function loadIssuesCached(
  cfg: PerfConfig,
  start: string,
  end: string | null,
  refresh = false
): Promise<CacheOutcome<IssueSet>> {
  const logicalKey = `performance:issues_raw_v3:${start}:${end ?? ""}`;
  return cached(logicalKey, cfg.cacheMinutesTeam, refresh, async () =>
    packIssueSet(await loadIssues(cfg, start, end))
  ).then((outcome) => ({
    ...outcome,
    value: unpackIssueSet(outcome.value),
  }));
}

/**
 * One person's issues for a window, cached per person. Loading the whole
 * window to show one person's epics moved megabytes (6.5 MB / ~6 s cold for a
 * year) and the set never fit in Redis; one person's slice is a few hundred
 * rows and does. Only history mode can narrow the read — in the other modes
 * this is the shared full-set cache, so nothing is duplicated per person.
 */
export function loadPersonIssuesCached(
  cfg: PerfConfig,
  person: { id: number; accountId: string | null; name: string },
  start: string,
  end: string | null,
  refresh = false
): Promise<CacheOutcome<IssueSet>> {
  if (cfg.useJiraLiveJql || !cfg.useJiraTableHistory) return loadIssuesCached(cfg, start, end, refresh);
  const logicalKey = `performance:issues_person_v1:${person.id}:${start}:${end ?? ""}`;
  return cached(logicalKey, cfg.cacheMinutesTeam, refresh, async () =>
    packIssueSet(await loadIssues(cfg, start, end, { accountId: person.accountId, name: person.name }))
  ).then((outcome) => ({
    ...outcome,
    value: unpackIssueSet(outcome.value),
  }));
}

export type EpicDateFields = {
  actualStart: string | null;
  dueDate: string | null;
  actualEnd: string | null;
  resolutionDate: string | null;
  createdDate: string | null;
};

/** Latest snapshot per key — no date window, for ritual epic headers. */
export async function loadEpicDateFieldsByKeys(keys: string[]): Promise<Map<string, EpicDateFields>> {
  const out = new Map<string, EpicDateFields>();
  const wanted = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
  if (wanted.length === 0) return out;

  const CHUNK = 200;
  for (let i = 0; i < wanted.length; i += CHUNK) {
    const chunk = wanted.slice(i, i + CHUNK);
    const rows = await prisma.$queryRaw<
      {
        issuekey: string;
        actualStart: Date | null;
        actualEnd: Date | null;
        resolvedDate: Date | null;
        createdDate: Date | null;
      }[]
    >`
      SELECT issuekey,
             actual_start AS "actualStart",
             actual_end AS "actualEnd",
             resolved_date AS "resolvedDate",
             created_date AS "createdDate"
      FROM jira_table_history
      WHERE id IN (SELECT MAX(id) FROM jira_table_history GROUP BY issuekey)
        AND issuekey IN (${Prisma.join(chunk)})
    `;
    for (const row of rows) {
      out.set(row.issuekey, {
        actualStart: row.actualStart?.toISOString() ?? null,
        dueDate: null,
        actualEnd: row.actualEnd?.toISOString() ?? null,
        resolutionDate: dstr(row.resolvedDate),
        createdDate: dstr(row.createdDate),
      });
    }
  }

  const missing = wanted.filter((key) => !out.has(key));
  if (missing.length === 0) return out;

  for (let i = 0; i < missing.length; i += CHUNK) {
    const chunk = missing.slice(i, i + CHUNK);
    const rows = await prisma.jiraIssue.findMany({
      where: { issueKey: { in: chunk }, deletedAt: null },
      select: { issueKey: true, createdDate: true, resolutionDate: true },
    });
    for (const row of rows) {
      out.set(row.issueKey, {
        actualStart: null,
        dueDate: null,
        actualEnd: null,
        resolutionDate: dstr(row.resolutionDate),
        createdDate: dstr(row.createdDate),
      });
    }
  }

  return out;
}
