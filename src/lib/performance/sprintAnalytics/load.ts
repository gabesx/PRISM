import type { User } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadActorContext } from "../actor";
import { analyseSprint, trendOf, type ChangeRow, type Coverage, type IssueInput, type SprintInput, type SprintReport } from "./metrics";
import type { SprintEvent } from "../sprintHistory";

// Stage 3C-2: read persisted sprint metadata and changelog events for one viewer.
// AUTHORIZATION IS HERE, in SQL: an issue reaches the metrics engine only if its assignee is one the viewer may see (visibleIds), so no
// count, list, trend, burndown or drilldown can contain another squad's issues. Unassigned issues are shown only to unrestricted viewers.
// A restricted viewer never learns that a hidden issue exists, and a sprint with no visible issue is not listed for them at all.

export type Filters = { project?: string | null; board?: number | null; squad?: string | null };
export type Scope = { allowed: number[] | null; /** Squads of the people this viewer may see: the only squads offered as filter options. */ squads?: string[] };

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,19}$/;
export const cleanProject = (v: string | null | undefined): string | null => (v && PROJECT_KEY.test(v) ? v.toUpperCase() : null);

/** The assignee ids this viewer may see under these filters. null = unrestricted. A squad filter can only NARROW what they may see. */
export async function scopeFor(user: User, filters: Filters): Promise<Scope> {
  const ctx = await loadActorContext(user);
  let allowed: number[] | null = ctx.visibleIds;
  if (filters.squad) {
    const inSquad = ctx.jiraUsers.filter((u) => u.squad === filters.squad).map((u) => u.id);
    allowed = allowed === null ? inSquad : inSquad.filter((id) => (allowed as number[]).includes(id));
  }
  const visible = ctx.visibleIds === null ? ctx.jiraUsers : ctx.jiraUsers.filter((u) => (ctx.visibleIds as number[]).includes(u.id));
  const squads = [...new Set(visible.map((u) => u.squad).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
  return { allowed, squads };
}

/** SQL for "the issue is in this viewer's scope". `ji` is the jira_issues alias. */
export const scopeSql = (scope: Scope) => (scope.allowed === null ? Prisma.sql`TRUE` : Prisma.sql`ji.assignee_id = ANY(${scope.allowed}::int[])`);

export type SprintListItem = { id: number; name: string; state: string; boardId: number | null; startAt: string | null; completeAt: string | null; issues: number };

export async function loadSprintList(scope: Scope, filters: Filters, limit = 60): Promise<SprintListItem[]> {
  const project = cleanProject(filters.project);
  const rows = await prisma.$queryRaw<Array<{ id: number; name: string; state: string; board_id: number | null; start_at: Date | null; complete_at: Date | null; n: bigint }>>(Prisma.sql`
    SELECT s.jira_sprint_id id, s.name, s.state, s.board_id, s.start_at, s.complete_at, count(DISTINCT m.jira_issue_id) n
    FROM jira_sprints s
    JOIN (
      SELECT jira_issue_id, jira_sprint_id FROM jira_issue_sprints
      UNION
      SELECT jira_issue_id, jira_sprint_id FROM jira_issue_sprint_events
    ) m ON m.jira_sprint_id = s.jira_sprint_id
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    WHERE ${scopeSql(scope)}
      AND (${project}::text IS NULL OR ident.project_key = ${project})
      AND (${filters.board ?? null}::int IS NULL OR s.board_id = ${filters.board ?? null})
    GROUP BY s.jira_sprint_id
    ORDER BY s.start_at DESC NULLS LAST, s.jira_sprint_id DESC
    LIMIT ${limit}`);
  return rows.map((r) => ({ id: r.id, name: r.name, state: r.state, boardId: r.board_id, startAt: r.start_at?.toISOString() ?? null, completeAt: r.complete_at?.toISOString() ?? null, issues: Number(r.n) }));
}

type IssueRow = { jira_issue_id: bigint; issue_key: string; summary: string | null; project_key: string | null; created_date: Date | null; assignee_id: number | null; status_name: string | null; story_point: number | null; is_current: boolean | null };

export async function loadSprintInputs(scope: Scope, filters: Filters, sprintId: number): Promise<{ sprint: SprintInput; issues: IssueInput[]; categories: Map<string, string> } | null> {
  const project = cleanProject(filters.project);
  const [s] = await prisma.$queryRaw<Array<{ id: number; name: string; state: string; board_id: number | null; start_at: Date | null; end_at: Date | null; complete_at: Date | null }>>`
    SELECT jira_sprint_id id, name, state, board_id, start_at, end_at, complete_at FROM jira_sprints WHERE jira_sprint_id = ${sprintId}`;
  if (!s) return null;
  if (filters.board != null && s.board_id !== filters.board) return null;

  const issueRows = await prisma.$queryRaw<IssueRow[]>(Prisma.sql`
    SELECT ident.jira_issue_id, ident.issue_key, ji.summary, ident.project_key, ji.created_date, ji.assignee_id,
           st.name status_name, ji.story_point, cur.is_current
    FROM jira_issue_identity ident
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_issue_sprints cur ON cur.jira_issue_id = ident.jira_issue_id AND cur.jira_sprint_id = ${sprintId} AND cur.is_current
    WHERE (cur.jira_issue_id IS NOT NULL OR EXISTS (SELECT 1 FROM jira_issue_sprint_events e WHERE e.jira_issue_id = ident.jira_issue_id AND e.jira_sprint_id = ${sprintId}))
      AND ${scopeSql(scope)}
      AND (${project}::text IS NULL OR ident.project_key = ${project})`);
  const ids = issueRows.map((r) => r.jira_issue_id);
  const empty = { sprint: toSprint(s), issues: [] as IssueInput[], categories: new Map<string, string>() };
  if (ids.length === 0) return empty;

  const [events, fields, coverage, statuses] = await Promise.all([
    prisma.$queryRaw<Array<{ jira_issue_id: bigint; history_id: bigint; action: string; event_at: Date }>>`
      SELECT jira_issue_id, history_id, action, event_at FROM jira_issue_sprint_events WHERE jira_sprint_id = ${sprintId} AND jira_issue_id = ANY(${ids}::bigint[]) ORDER BY event_at, history_id`,
    prisma.$queryRaw<Array<{ jira_issue_id: bigint; field_key: string; from_value: string | null; to_value: string | null; event_at: Date }>>`
      SELECT jira_issue_id, field_key, from_value, to_value, event_at FROM jira_issue_field_events WHERE jira_issue_id = ANY(${ids}::bigint[]) AND field_key IN ('status', 'resolution', 'story_points') ORDER BY event_at, history_id, item_index`,
    prisma.$queryRaw<Array<{ jira_issue_id: bigint; status: string }>>`SELECT jira_issue_id, status FROM jira_issue_history_coverage WHERE jira_issue_id = ANY(${ids}::bigint[])`,
    prisma.$queryRaw<Array<{ name: string; status_category: string | null }>>`SELECT name, status_category FROM jira_statuses WHERE deleted_at IS NULL`,
  ]);

  const evBy = new Map<string, SprintEvent[]>();
  for (const e of events) {
    const k = String(e.jira_issue_id);
    const list = evBy.get(k) ?? [];
    list.push({ historyId: String(e.history_id), at: e.event_at.toISOString(), sprintId, action: e.action as "added" | "removed" });
    evBy.set(k, list);
  }
  const fBy = new Map<string, { status: ChangeRow[]; resolution: ChangeRow[]; points: ChangeRow[] }>();
  for (const f of fields) {
    const k = String(f.jira_issue_id);
    const bucket = fBy.get(k) ?? { status: [], resolution: [], points: [] };
    const row = { at: f.event_at.toISOString(), from: f.from_value, to: f.to_value };
    (f.field_key === "status" ? bucket.status : f.field_key === "resolution" ? bucket.resolution : bucket.points).push(row);
    fBy.set(k, bucket);
  }
  const covBy = new Map(coverage.map((c) => [String(c.jira_issue_id), c.status as Coverage]));

  const issues: IssueInput[] = issueRows.map((r) => {
    const k = String(r.jira_issue_id);
    const f = fBy.get(k) ?? { status: [], resolution: [], points: [] };
    return {
      jiraIssueId: k, key: r.issue_key, summary: r.summary, projectKey: r.project_key, createdAt: r.created_date?.toISOString() ?? null, assigneeId: r.assignee_id,
      coverage: covBy.get(k) ?? "none", sprintEvents: evBy.get(k) ?? [], currentInSprint: r.is_current === true,
      status: f.status, resolution: f.resolution, points: f.points, currentStatus: r.status_name, currentPoints: r.story_point,
    };
  });
  const categories = new Map<string, string>();
  for (const st of statuses) if (st.status_category) categories.set(st.name, st.status_category);
  return { sprint: toSprint(s), issues, categories };
}

const toSprint = (s: { id: number; name: string; state: string; board_id: number | null; start_at: Date | null; end_at: Date | null; complete_at: Date | null }): SprintInput => ({
  id: s.id, name: s.name, state: s.state as SprintInput["state"], boardId: s.board_id, startAt: s.start_at?.toISOString() ?? null, endAt: s.end_at?.toISOString() ?? null, completeAt: s.complete_at?.toISOString() ?? null,
});

export async function loadSprintReport(scope: Scope, filters: Filters, sprintId: number, now = new Date()): Promise<SprintReport | null> {
  const input = await loadSprintInputs(scope, filters, sprintId);
  if (!input) return null;
  return analyseSprint(input.sprint, input.issues, { categoryOf: (s) => input.categories.get(s) ?? null }, now.toISOString());
}

/** The last closed sprints in this viewer's scope, oldest first, with the trend and predictability computed from them. */
export async function loadSprintTrend(scope: Scope, filters: Filters, count = 8, now = new Date()) {
  const closed = (await loadSprintList(scope, filters, 60)).filter((s) => s.state === "closed" && s.completeAt).slice(0, count).reverse();
  const reports: SprintReport[] = [];
  for (const s of closed) {
    const r = await loadSprintReport(scope, filters, s.id, now);
    if (r) reports.push(r);
  }
  return trendOf(reports);
}

/** Filter choices drawn only from what this viewer can already see. */
export async function loadFilterOptions(scope: Scope): Promise<{ projects: string[]; boards: number[]; squads: string[] }> {
  const projects = await prisma.$queryRaw<Array<{ project_key: string }>>(Prisma.sql`
    SELECT DISTINCT ident.project_key
    FROM jira_issue_identity ident
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    WHERE ident.project_key IS NOT NULL AND ${scopeSql(scope)}
      AND EXISTS (SELECT 1 FROM jira_issue_sprints l WHERE l.jira_issue_id = ident.jira_issue_id)
    ORDER BY 1 LIMIT 200`);
  const boards = (await loadSprintList(scope, {}, 200)).map((s) => s.boardId).filter((b): b is number => b !== null);
  return { projects: projects.map((p) => p.project_key), boards: [...new Set(boards)].sort((a, b) => a - b), squads: scope.squads ?? [] };
}
