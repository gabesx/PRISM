import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/capacity/access";
import { addDays, type Ymd } from "@/lib/capacity/calc";
import { computeCapacityForServer, MIN_GROUP_MEMBERS, type PlanningContext } from "@/lib/capacity/load";
import { localDateStr, todayStr } from "@/lib/performance/dates";
import { classifyStatus, effectiveSP, isExcludedStatus, type NormIssue } from "@/lib/performance/issues";
import { isWipExcludedType } from "@/lib/performance/team";
import { buildDistribution, NO_SQUAD, sideBySide, type DistributionReport, type PersonRow, type WorkloadIssue } from "./distribution";

// Phase 4B read path. Visibility is applied IN THE QUERY: only issues assigned to people the viewer may see are loaded (unassigned issues only for an
// unrestricted viewer, exactly as the sprint analytics do), so no aggregate, filter option, drilldown or trend can contain a hidden person's issue.
// Filter OPTIONS are derived from the loaded, visible issues, never from global tables. No shared cache is used: every response is computed for
// its viewer and sent `private, no-store`.

export const MAX_ISSUES = 20_000;
export type DistributionFilters = { project?: string[]; squad?: string[]; priority?: string[]; status?: string[]; type?: string[]; sprint?: string[]; engineer?: number[] };

type Row = {
  issue_key: string; summary: string | null; created_date: Date | null; resolution_date: Date | null; story_point: number | null; estimated_story_point: number | null;
  assignee_id: number | null; status_name: string | null; status_category: string | null; priority_name: string | null; type_name: string | null; project_key: string | null;
};

export type LoadedIssue = WorkloadIssue & { summary: string | null };
export type LoadedSet = { issues: LoadedIssue[]; truncated: boolean; asOf: Ymd; blockedSignal: boolean };

async function loadIssueRows(ctx: PlanningContext, asOf: Ymd, trendWeeks: number): Promise<{ rows: Row[]; truncated: boolean }> {
  const scope = ctx.visibleIds === null ? Prisma.sql`TRUE` : Prisma.sql`ji.assignee_id = ANY(${ctx.visibleIds}::int[])`;
  const since = new Date(`${addDays(asOf, -7 * trendWeeks - 7)}T00:00:00.000Z`);
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT ji.issue_key, ji.summary, ji.created_date, ji.resolution_date, ji.story_point, ji.estimated_story_point, ji.assignee_id,
           st.name status_name, st.status_category, pr.name priority_name, it.name type_name, pj.project_key
    FROM jira_issues ji
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_priorities pr ON pr.id = ji.priority_id
    LEFT JOIN jira_issue_types it ON it.id = ji.issue_type_id
    LEFT JOIN jira_projects pj ON pj.id = ji.project_id
    WHERE ji.deleted_at IS NULL AND ${scope}
      AND (ji.resolution_date IS NULL OR ji.resolution_date >= ${since} OR ji.created_date >= ${since})
    ORDER BY ji.issue_key
    LIMIT ${MAX_ISSUES + 1}`);
  return { rows: rows.slice(0, MAX_ISSUES), truncated: rows.length > MAX_ISSUES };
}

const day = (d: Date | null): Ymd | null => (d ? localDateStr(d) : null);

/** The viewer's visible issues, classified with the SAME rules as the Workload page and attributed to exactly one squad each. */
export async function loadWorkloadSet(ctx: PlanningContext, opts: { asOf?: Ymd; trendWeeks?: number } = {}): Promise<LoadedSet> {
  const asOf = opts.asOf ?? todayStr();
  const { rows, truncated } = await loadIssueRows(ctx, asOf, opts.trendWeeks ?? 8);
  const keys = rows.map((r) => r.issue_key);
  const assignees = [...new Set(rows.map((r) => r.assignee_id).filter((x): x is number => x !== null))];

  // Squad attribution: the membership in force on asOf with the largest share (ties: alphabetical); else the roster squad; else none.
  const mems = assignees.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: assignees }, validFrom: { lte: new Date(`${asOf}T00:00:00.000Z`) }, OR: [{ validTo: null }, { validTo: { gte: new Date(`${asOf}T00:00:00.000Z`) } }] }, select: { jiraUserId: true, squad: true, allocationPct: true } });
  const squadOf = new Map<number, string>();
  for (const m of [...mems].sort((a, b) => b.allocationPct - a.allocationPct || a.squad.localeCompare(b.squad))) if (!squadOf.has(m.jiraUserId)) squadOf.set(m.jiraUserId, m.squad);
  const hasExplicit = new Set((assignees.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: assignees } }, select: { jiraUserId: true }, distinct: ["jiraUserId"] })).map((m) => m.jiraUserId));
  const rosterSquad = new Map(ctx.people.map((p) => [p.id, p.squad]));
  const attribute = (id: number | null): string | null => (id === null ? null : squadOf.get(id) ?? (hasExplicit.has(id) ? null : rosterSquad.get(id) ?? null));

  // Current sprint (one per issue: the most recently started), so an issue in two sprints is still one issue.
  const sprints = keys.length === 0 ? [] : await prisma.$queryRaw<{ issue_key: string; name: string }[]>(Prisma.sql`
    SELECT DISTINCT ON (ident.issue_key) ident.issue_key, s.name
    FROM jira_issue_sprints cur
    JOIN jira_issue_identity ident ON ident.jira_issue_id = cur.jira_issue_id
    JOIN jira_sprints s ON s.jira_sprint_id = cur.jira_sprint_id
    WHERE cur.is_current AND ident.issue_key = ANY(${keys}::text[])
    ORDER BY ident.issue_key, s.start_at DESC NULLS LAST, s.jira_sprint_id DESC`);
  const sprintOf = new Map(sprints.map((s) => [s.issue_key, s.name]));

  // Blocked signal: a status whose name contains "block", or an inbound "blocks" link from an issue that is not done. If the data holds neither
  // kind of signal anywhere, blocked is UNKNOWN for every issue (null), never false.
  const [blockStatusCount, linkCount] = await Promise.all([
    prisma.jiraStatus.count({ where: { deletedAt: null, name: { contains: "block", mode: "insensitive" } } }),
    prisma.jiraIssueLink.count({ where: { linkType: { contains: "block", mode: "insensitive" } } }),
  ]);
  const blockedSignal = blockStatusCount > 0 || linkCount > 0;
  const blockedByLink = new Set<string>();
  if (linkCount > 0 && keys.length > 0) {
    const links = await prisma.$queryRaw<{ to_key: string }[]>(Prisma.sql`
      SELECT DISTINCT l.to_key FROM jira_issue_links l
      LEFT JOIN jira_issues b ON b.issue_key = l.from_key AND b.deleted_at IS NULL
      LEFT JOIN jira_statuses bs ON bs.id = b.status_id
      WHERE l.link_type ILIKE '%block%' AND l.to_key = ANY(${keys}::text[]) AND COALESCE(bs.status_category, '') <> 'done'`);
    for (const l of links) blockedByLink.add(l.to_key);
  }

  const issues: LoadedIssue[] = rows.map((r) => {
    const norm: NormIssue = {
      id: null, issueKey: r.issue_key, summary: r.summary, createdDate: day(r.created_date), updatedDate: null, resolutionDate: day(r.resolution_date), resolvedAt: null,
      typeName: r.type_name, priorityName: r.priority_name, severityName: null, statusName: r.status_name ?? "", statusCategory: r.status_category, statusReferenceId: null,
      projectKey: r.project_key, serviceName: null, parentKey: null, parentSummary: null, parentType: null, labels: [], assigneeId: r.assignee_id, testerId: null, assigneeName: null,
      engineerName: null, testerName: null, ownerName: null, reporterName: null, storyPoint: r.story_point, estimatedStoryPoint: r.estimated_story_point, sprintCount: 0, sprintName: null,
      inProgressSeconds: null, actualStart: null, actualEnd: null, dueDate: null, excluded: false, fromHistory: false,
    };
    const status = r.status_name ?? "";
    return {
      key: r.issue_key, summary: r.summary, assigneeId: r.assignee_id, squad: attribute(r.assignee_id), project: r.project_key, priority: r.priority_name, type: r.type_name, status,
      workflow: classifyStatus(norm, ctx.perf), excluded: isExcludedStatus(status, ctx.perf), wipExcluded: isWipExcludedType(norm, ctx.perf),
      points: r.story_point == null && r.estimated_story_point == null ? null : effectiveSP(norm), created: norm.createdDate, resolved: norm.resolutionDate,
      sprint: sprintOf.get(r.issue_key) ?? null,
      blocked: !blockedSignal ? null : /block/i.test(status) || blockedByLink.has(r.issue_key),
    };
  });
  return { issues, truncated, asOf, blockedSignal };
}

const inList = <T,>(list: T[] | undefined, v: T | null | undefined, empty: T) => !list || list.length === 0 || list.includes((v ?? empty) as T);

export function applyFilters(issues: LoadedIssue[], f: DistributionFilters, individual: boolean): LoadedIssue[] {
  return issues.filter((i) =>
    inList(f.project, i.project, "Unspecified") && inList(f.squad, i.squad, NO_SQUAD) && inList(f.priority, i.priority, "Unspecified") &&
    inList(f.status, i.status, "Unspecified") && inList(f.type, i.type, "Unspecified") && inList(f.sprint, i.sprint, "No sprint") &&
    // An engineer filter from someone with no individual access is ignored rather than honoured, so it cannot be used to probe individuals.
    (!individual || !f.engineer || f.engineer.length === 0 || (i.assigneeId !== null && f.engineer.includes(i.assigneeId))));
}

export type DistributionView = {
  report: Omit<DistributionReport, "people">;
  people: (PersonRow & { name: string; capacity: ReturnType<typeof sideBySide>["capacity"]; allocationPct: number | null; indicator: ReturnType<typeof sideBySide>["indicator"] })[] | null;
  options: { project: string[]; squad: string[]; priority: string[]; status: string[]; type: string[]; sprint: string[]; engineer: { id: number; name: string }[] | null };
  capacity: { squad: string; members: number; deliveryHours: number | null; plannedHours: number | null; allocationPct: number | null; complete: boolean; suppressed: boolean }[] | null;
  restricted: boolean;
  truncated: boolean;
  blockedSignal: boolean;
  generatedAt: string;
  /** Latest time any issue in scope was written to the database by the sync: how fresh the Jira data is. */
  dataThrough: string | null;
};

export async function loadDistribution(ctx: PlanningContext, filters: DistributionFilters, opts: { asOf?: Ymd; period?: { start: Ymd; end: Ymd } | null } = {}): Promise<DistributionView> {
  const individual = can(ctx.user, "capacity.view_individual");
  const set = await loadWorkloadSet(ctx, { asOf: opts.asOf });
  const visible = set.issues;
  const filtered = applyFilters(visible, filters, individual);
  const full = buildDistribution(filtered, { asOf: set.asOf });
  const names = new Map(ctx.people.map((p) => [p.id, p.name]));
  const optionsOf = (f: (i: LoadedIssue) => string | null, empty: string) => [...new Set(visible.filter((i) => !i.excluded && i.workflow !== "done").map((i) => f(i) ?? empty))].sort((a, b) => a.localeCompare(b));

  // Capacity next to assigned work, per squad shown. Only with a period; never converted into a ratio with story points.
  let capacity: DistributionView["capacity"] = null;
  const capByPerson = new Map<number, { deliveryHours: number; status: string; allocationPct: number | null }>();
  if (opts.period) {
    capacity = [];
    for (const row of full.bySquad.filter((s) => s.name !== NO_SQUAD).slice(0, 30)) {
      const c = await computeCapacityForServer(ctx, row.name, opts.period.start, opts.period.end);
      const small = !individual && c.result.totals.members < MIN_GROUP_MEMBERS;
      capacity.push({ squad: row.name, members: c.result.totals.members, deliveryHours: small ? null : c.result.totals.deliveryHours, plannedHours: small ? null : c.result.totals.plannedHours, allocationPct: small ? null : c.result.totals.allocationPct, complete: c.result.totals.complete, suppressed: small });
      for (const p of c.result.people) if (!capByPerson.has(p.jiraUserId)) capByPerson.set(p.jiraUserId, { deliveryHours: p.deliveryHours, status: p.status, allocationPct: p.allocationPct });
    }
  }
  const { people, ...report } = full;
  const dataThrough = await prisma.jiraIssue.aggregate({ where: { deletedAt: null, ...(ctx.visibleIds === null ? {} : { assigneeId: { in: ctx.visibleIds } }) }, _max: { updatedAt: true } });
  return {
    report,
    people: individual ? people.map((p) => { const s = sideBySide(p, capByPerson.get(p.assigneeId) ?? null); return { ...p, name: names.get(p.assigneeId) ?? "Unknown", capacity: s.capacity, allocationPct: s.allocationPct, indicator: s.indicator }; }) : null,
    options: {
      project: optionsOf((i) => i.project, "Unspecified"), squad: optionsOf((i) => i.squad, NO_SQUAD), priority: optionsOf((i) => i.priority, "Unspecified"),
      status: optionsOf((i) => i.status, "Unspecified"), type: optionsOf((i) => i.type, "Unspecified"), sprint: optionsOf((i) => i.sprint, "No sprint"),
      engineer: individual ? ctx.people.filter((p) => visible.some((i) => i.assigneeId === p.id)).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)) : null,
    },
    capacity, restricted: ctx.restricted, truncated: set.truncated, blockedSignal: set.blockedSignal, generatedAt: new Date().toISOString(), dataThrough: dataThrough._max.updatedAt?.toISOString() ?? null,
  };
}

export type DrillPage = { rows: DrillRow[]; total: number; page: number; pageSize: number; pageCount: number };
export const DRILL_DEFAULT_PAGE_SIZE = 50, DRILL_MAX_PAGE_SIZE = 100;

export type DrillRow = { key: string; summary: string | null; status: string; priority: string | null; type: string | null; project: string | null; squad: string | null; points: number | null; ageDays: number | null; blocked: boolean | null; sprint: string | null; assignee: string | null };

/** Issue-level drilldown for one dimension value, inside the same scope and filters. Assignee names only for viewers with individual access. */
export async function loadDrilldown(ctx: PlanningContext, filters: DistributionFilters, drill: { dimension: "priority" | "project" | "type" | "status" | "squad" | "sprint" | "aging" | "wip" | "unassigned" | "blocked"; value?: string }, opts: { asOf?: Ymd; page?: number; pageSize?: number } = {}): Promise<DrillPage> {
  const individual = can(ctx.user, "capacity.view_individual");
  const set = await loadWorkloadSet(ctx, { asOf: opts.asOf });
  const asOf = set.asOf;
  const names = new Map(ctx.people.map((p) => [p.id, p.name]));
  const active = applyFilters(set.issues, filters, individual).filter((i) => !i.excluded && i.workflow !== "done");
  const age = (i: LoadedIssue) => (i.created ? Math.max(0, Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${i.created}T00:00:00Z`)) / 86_400_000)) : null);
  const match = (i: LoadedIssue): boolean => {
    const v = drill.value ?? "";
    switch (drill.dimension) {
      case "priority": return (i.priority ?? "Unspecified") === v;
      case "project": return (i.project ?? "Unspecified") === v;
      case "type": return (i.type ?? "Unspecified") === v;
      case "status": return (i.status || "Unspecified") === v;
      case "squad": return (i.squad ?? NO_SQUAD) === v;
      case "sprint": return (i.sprint ?? "No sprint") === v;
      case "wip": return i.workflow === "in_progress" && !i.wipExcluded;
      case "unassigned": return i.assigneeId === null;
      case "blocked": return i.blocked === true;
      case "aging": { const a = age(i); const m = /^(\d+)-(\d+) days$/.exec(v) ?? /^(\d+)\+ days$/.exec(v); if (!m || a === null) return false; return a >= Number(m[1]) && (m[2] === undefined || a <= Number(m[2])); }
    }
  };
  // Total and rows are both computed from the visibility-scoped, filtered set, so a count can never reveal hidden issues. Stable order: issue key, plain code-unit comparison.
  const hits = active.filter(match).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const pageSize = Math.min(DRILL_MAX_PAGE_SIZE, Math.max(1, Math.trunc(opts.pageSize ?? DRILL_DEFAULT_PAGE_SIZE)));
  const page = Math.max(1, Math.trunc(opts.page ?? 1));
  const pageCount = Math.ceil(hits.length / pageSize);
  return { total: hits.length, page, pageSize, pageCount, rows: hits.slice((page - 1) * pageSize, page * pageSize).map((i) => ({ key: i.key, summary: i.summary, status: i.status, priority: i.priority, type: i.type, project: i.project, squad: i.squad, points: i.points, ageDays: age(i), blocked: i.blocked, sprint: i.sprint, assignee: individual && i.assigneeId !== null ? names.get(i.assigneeId) ?? null : null })) };
}
