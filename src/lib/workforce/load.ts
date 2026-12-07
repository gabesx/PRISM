import { prisma } from "@/lib/db";
import { can } from "@/lib/capacity/access";
import { MAX_ALL_SQUADS } from "@/lib/capacity/allSquads";
import { computeSquadCapacity, type PersonCapacity, type SquadCapacity } from "@/lib/capacity/calc";
import { gather, listSquads, MIN_GROUP_MEMBERS, type PlanningContext } from "@/lib/capacity/load";
import {
  applyScenario,
  autoGranularity,
  buildRoleRows,
  buildRoleTeamCells,
  buildTeamRow,
  periodBuckets,
  totalRows,
  UNSPECIFIED_ROLE,
  type Bucket,
  type PersonRoleInput,
  type RoleRow,
  type RoleTeamCell,
  type RowTotals,
  type ScenarioOp,
  type ScenarioPerson,
  type TeamRow,
} from "./analysis";

// Workforce Analysis read path. AUTHORIZATION IS HERE, at the query, exactly as in lib/capacity/load.ts: only people in the viewer's visibility scope are
// loaded, a group too small to be anything but a statement about individuals is suppressed for a viewer without capacity.view_individual, and names and
// per-person figures leave this module only for viewers with that capability. Nothing is written: no table, no setting, no audit row.

const CONCURRENCY = 4;
const STALE_DAYS = 90;
/** Team leads record planned hours monthly (decision), so a plan untouched for more than a month plus a week of grace is flagged. */
const PLAN_STALE_DAYS = 35;
const DAY_MS = 86_400_000;

export type WorkforceParams = {
  start: string;
  end: string;
  /** Team (squad) names. Empty = every team the viewer may list. A name the viewer may not see is dropped, as if it did not exist. */
  teams: string[];
  /** Declared roles (roster). Empty = all. "Not declared" selects people with no declared role. */
  roles: string[];
  granularity: "week" | "month" | "auto";
};

export type WorkforcePerson = {
  jiraUserId: number;
  name: string;
  role: string | null;
  level: string | null;
  teams: { team: string; sharePct: number }[];
  grossHours: number;
  unavailableHours: number;
  netHours: number;
  nonDeliveryHours: number;
  /** Net available minus non-delivery hours: what the team gap is measured against. */
  deliveryHours: number;
  status: PersonCapacity["status"];
  flags: string[];
};

export type Unavailable = { available: false; reason: string };

export type WorkforceView = {
  generatedAt: string;
  period: { start: string; end: string };
  granularity: "week" | "month";
  restricted: boolean;
  individualAccess: boolean;
  /** The filters as they were applied (after dropping names the viewer cannot see), echoed so every card and export can show them. */
  filters: {
    teams: string[];
    availableTeams: string[];
    roles: string[];
    availableRoles: string[];
    employmentStatus: { value: "active"; note: string };
    skill: Unavailable;
  };
  truncated: boolean;
  totals: RowTotals;
  teams: TeamRow[];
  /** One list of team rows per period bucket, in bucket order (same teams, same order as `teams`). */
  periods: { bucket: Bucket; rows: TeamRow[]; totals: RowTotals }[];
  roles: { rows: RoleRow[]; cells: RoleTeamCell[]; declaredPeople: number | null; undeclaredPeople: number | null };
  /** Per-person aggregates: null unless the viewer holds capacity.view_individual. */
  people: WorkforcePerson[] | null;
  skills: Unavailable;
  demand: { committed: { available: true; source: string }; forecast: Unavailable; historical: Unavailable };
  warnings: { code: string; message: string; teams: string[] }[];
  freshness: { membershipsUpdatedAt: string | null; schedulesUpdatedAt: string | null; adjustmentsUpdatedAt: string | null; stale: boolean };
};

type TeamCompute = {
  team: string;
  whole: SquadCapacity;
  buckets: SquadCapacity[];
  quality: string[];
  warnCodes: string[];
  freshness: WorkforceView["freshness"];
  /** Role filter applied and 1..MIN_GROUP_MEMBERS-1 of the team's people are filtered out: (unfiltered - filtered) would recover them. */
  complementSmall: boolean;
};

async function mapBounded<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const roleKey = (r: string | null | undefined) => (r?.trim() || UNSPECIFIED_ROLE).toLowerCase();
const maxIso = (xs: (string | null)[]) => xs.filter((x): x is string => !!x).sort().at(-1) ?? null;

export async function computeWorkforce(ctx: PlanningContext, params: WorkforceParams, now: Date = new Date()): Promise<{ view: WorkforceView; scenarioPeople: ScenarioPerson[] }> {
  const individual = can(ctx.user, "capacity.view_individual");
  const granularity = params.granularity === "auto" ? autoGranularity(params.start, params.end) : params.granularity;
  const buckets = periodBuckets(params.start, params.end, granularity);

  const listed = await listSquads(ctx);
  const wanted = params.teams.length === 0 ? listed : listed.filter((t) => params.teams.includes(t));
  const chosen = wanted.slice(0, MAX_ALL_SQUADS);

  // Declared role (roster) and level: the only role source. Never inferred from Jira assignments or Workload Analysis.
  const attrs = ctx.people.length === 0 ? [] : await prisma.jiraUser.findMany({ where: { id: { in: ctx.people.map((p) => p.id) } }, select: { id: true, role: true, level: true } });
  const roleById = new Map(attrs.map((a) => [a.id, a.role]));
  const levelById = new Map(attrs.map((a) => [a.id, a.level]));
  const nameById = new Map(ctx.people.map((p) => [p.id, p.name]));
  const availableRoles = [...new Set(ctx.people.map((p) => roleById.get(p.id)?.trim() || UNSPECIFIED_ROLE))].sort((a, b) => (a === UNSPECIFIED_ROLE ? 1 : b === UNSPECIFIED_ROLE ? -1 : a.localeCompare(b)));
  const roleSet = new Set(params.roles.map((r) => r.toLowerCase()));
  const roleAllowed = (id: number) => roleSet.size === 0 || roleSet.has(roleKey(roleById.get(id)));

  const computed = await mapBounded(chosen, CONCURRENCY, async (team): Promise<TeamCompute> => {
    const g = await gather(ctx, team, params.start, params.end, false);
    // Filter by PERSON (all of a person's memberships stay), so a person's cross-team allocation is still checked and nobody is counted twice.
    const memberships = roleSet.size === 0 ? g.input.memberships : g.input.memberships.filter((m) => roleAllowed(m.jiraUserId));
    // Committed demand is recorded PER TEAM. The shared engine would count a planned record that names no team toward every team its person belongs to
    // (double counting demand for someone split across teams), so here only planned hours assigned to THIS team count; unassigned ones are reported.
    const adjustments = g.input.adjustments.filter((a) => a.kind !== "planned" || a.squad === team);
    const memberIds = new Set(memberships.filter((m) => m.squad === team).map((m) => m.jiraUserId));
    const unassigned = g.input.adjustments.filter((a) => a.kind === "planned" && a.squad === null && memberIds.has(a.jiraUserId)).length;
    // Complementary suppression: a filtered figure next to the unfiltered one would reveal the people the filter removed when there are only 1-2 of them.
    const allIds = new Set(g.input.memberships.filter((m) => m.squad === team).map((m) => m.jiraUserId));
    const hidden = allIds.size - memberIds.size;
    const complementSmall = !individual && roleSet.size > 0 && hidden > 0 && hidden < MIN_GROUP_MEMBERS;
    const base = { ...g.input, memberships, adjustments };
    const whole = computeSquadCapacity(base);
    const per = buckets.map((b) => computeSquadCapacity({ ...base, period: { start: b.start, end: b.end } }));
    const quality: string[] = [];
    const warnCodes: string[] = [];
    const add = (code: string, msg: string) => { quality.push(msg); warnCodes.push(code); };
    if (unassigned > 0) add("plan_unassigned", `${unassigned} planned-hours ${unassigned === 1 ? "record names" : "records name"} no team and ${unassigned === 1 ? "is" : "are"} not counted as demand for any team. Assign a team to include ${unassigned === 1 ? "it" : "them"}.`);
    if (g.implied.size > 0) add("roster_implied", "Some members come from the roster (implied membership), not from a capacity record.");
    const noList = g.regions.filter((r) => (g.holidayCounts[r] ?? 0) === 0);
    if (noList.length > 0) add("no_holiday_list", `No holidays are recorded in this period for region ${noList.join(", ")}; holidays there are not subtracted.`);
    if (whole.flags.includes("cross_squad_allocation_over_100")) add("allocation_over_100", "Someone is allocated over 100% across teams; their hours were scaled down so they are counted once.");
    if (whole.people.some((p) => p.flags.includes("overlapping_schedules"))) add("overlapping_schedules", "Overlapping schedule records exist; the most recently effective one was used.");
    if (whole.people.some((p) => p.flags.includes("override_applied"))) add("override_applied", "An authorised manual override replaced computed hours for some people.");
    if (g.merge.accounts > 0) add("merged_accounts", "Records of merged Jira accounts were counted under the person they are merged into.");
    const upd = g.freshness.schedulesUpdatedAt;
    const staleSchedules = upd != null && (now.getTime() - new Date(upd).getTime()) / DAY_MS > STALE_DAYS;
    if (staleSchedules) add("stale_schedules", `Schedule records were last updated more than ${STALE_DAYS} days ago.`);
    // Committed demand is recorded monthly by team leads. APPROXIMATION: the stamp is the newest change to any planning adjustment loaded for the team's
    // people (planned, non-delivery or override), not to planned hours alone, so this can miss a stale plan but never invents one.
    const adjAt = g.freshness.adjustmentsUpdatedAt;
    if (whole.totals.plannedHours > 0 && adjAt != null && (now.getTime() - new Date(adjAt).getTime()) / DAY_MS > PLAN_STALE_DAYS)
      add("stale_plan", `Planned hours (and other planning adjustments) were last changed more than ${PLAN_STALE_DAYS} days ago. Team leads are expected to update them monthly and when scope or staffing changes.`);
    return { team, whole, buckets: per, quality, warnCodes, freshness: { ...g.freshness, stale: staleSchedules }, complementSmall };
  });

  const isSuppressed = (c: SquadCapacity, t: TeamCompute) => !individual && c.totals.members > 0 && (c.totals.members < MIN_GROUP_MEMBERS || t.complementSmall);
  const rowOf = (t: TeamCompute, cap: SquadCapacity, period: { start: string; end: string }) =>
    buildTeamRow({ team: t.team, period, capacity: cap, suppressed: isSuppressed(cap, t), dataQuality: t.quality });

  const teamRows = computed.map((t) => rowOf(t, t.whole, { start: params.start, end: params.end }));

  // Distinct people across teams, over the period, from reportable teams only.
  const byPerson = new Map<number, { teams: { team: string; sharePct: number }[]; gross: number; unavailable: number; net: number; nonDelivery: number; delivery: number; statuses: PersonCapacity["status"][]; flags: Set<string> }>();
  const scenarioPeople: ScenarioPerson[] = [];
  for (const t of computed) {
    if (isSuppressed(t.whole, t)) continue;
    for (const p of t.whole.people) {
      if (p.status === "not_member") continue;
      const e = byPerson.get(p.jiraUserId) ?? { teams: [], gross: 0, unavailable: 0, net: 0, nonDelivery: 0, delivery: 0, statuses: [], flags: new Set<string>() };
      e.teams.push({ team: t.team, sharePct: p.sharePct });
      e.gross += p.grossHours; e.unavailable += p.unavailableHours; e.net += p.availableHours; e.nonDelivery += p.nonDeliveryHours; e.delivery += p.deliveryHours;
      e.statuses.push(p.status);
      for (const f of p.flags) e.flags.add(f);
      byPerson.set(p.jiraUserId, e);
      scenarioPeople.push({ jiraUserId: p.jiraUserId, team: t.team, netHours: p.availableHours, deliveryHours: p.deliveryHours, known: p.status === "known" });
    }
  }
  const worst = (s: PersonCapacity["status"][]): PersonCapacity["status"] => (s.includes("unknown") ? "unknown" : s.includes("partial") ? "partial" : "known");
  const roleInputs: PersonRoleInput[] = [...byPerson.entries()].map(([id, e]) => ({ jiraUserId: id, role: roleById.get(id) ?? null, teams: e.teams.map((x) => x.team), netHours: e.net, status: worst(e.statuses) }));
  const roleRows = buildRoleRows(roleInputs, { individual });
  const cells = buildRoleTeamCells(roleInputs, { individual });
  const undeclared = roleInputs.filter((p) => !p.role?.trim()).length;

  const periods = buckets.map((bucket, i) => {
    const rows = computed.map((t) => rowOf(t, t.buckets[i], { start: bucket.start, end: bucket.end }));
    const distinct = new Set(computed.flatMap((t) => (isSuppressed(t.buckets[i], t) ? [] : t.buckets[i].people.filter((p) => p.status !== "not_member").map((p) => p.jiraUserId)))).size;
    return { bucket, rows, totals: totalRows(rows, distinct) };
  });

  const people: WorkforcePerson[] | null = individual
    ? [...byPerson.entries()]
        .map(([id, e]) => ({
          jiraUserId: id,
          name: nameById.get(id) ?? "Unknown",
          role: roleById.get(id)?.trim() || null,
          level: levelById.get(id)?.trim() || null,
          teams: e.teams,
          grossHours: Math.round(e.gross * 100) / 100,
          unavailableHours: Math.round(e.unavailable * 100) / 100,
          netHours: Math.round(e.net * 100) / 100,
          nonDeliveryHours: Math.round(e.nonDelivery * 100) / 100,
          deliveryHours: Math.round(e.delivery * 100) / 100,
          status: worst(e.statuses),
          flags: [...e.flags].sort(),
        }))
        // Alphabetical on purpose: the default order must not rank people by any figure.
        .sort((a, b) => a.name.localeCompare(b.name))
    : null;

  const warnMap = new Map<string, { message: string; teams: string[] }>();
  for (const t of computed) {
    for (let i = 0; i < t.warnCodes.length; i++) {
      const w = warnMap.get(t.warnCodes[i]) ?? { message: t.quality[i], teams: [] };
      w.teams.push(t.team);
      warnMap.set(t.warnCodes[i], w);
    }
  }
  if (ctx.restricted) warnMap.set("restricted_view", { message: "These figures cover only the people your access allows.", teams: [] });
  if (undeclared > 0) warnMap.set("role_not_declared", { message: `${undeclared} ${undeclared === 1 ? "person has" : "people have"} no declared role in the roster. They are grouped as "${UNSPECIFIED_ROLE}"; no role is inferred.`, teams: [] });
  const suppressedTeams = teamRows.filter((r) => r.status === "suppressed").map((r) => r.team);
  if (suppressedTeams.length > 0) warnMap.set("suppressed_teams", { message: `${suppressedTeams.length} team(s) have fewer than ${MIN_GROUP_MEMBERS} people and are not reported at your access level; totals leave them out.`, teams: [] });

  const distinctAll = byPerson.size;
  return {
    view: {
      generatedAt: now.toISOString(),
      period: { start: params.start, end: params.end },
      granularity,
      restricted: ctx.restricted,
      individualAccess: individual,
      filters: {
        teams: chosen,
        availableTeams: listed,
        roles: params.roles,
        availableRoles,
        employmentStatus: { value: "active", note: "Only active people are loaded. Inactive and removed people are not available for planning here." },
        skill: { available: false, reason: "No skills or competencies source exists in this application, so a skill filter is not offered." },
      },
      truncated: wanted.length > chosen.length,
      totals: totalRows(teamRows, distinctAll),
      teams: teamRows,
      periods,
      roles: { rows: roleRows, cells, declaredPeople: roleInputs.length - undeclared, undeclaredPeople: undeclared },
      people,
      skills: { available: false, reason: "No skills or competencies are recorded anywhere in this application (the roster holds a declared role and level only). Skill coverage and single-skill dependencies are not shown; nothing is inferred from Jira work." },
      demand: {
        committed: { available: true, source: "Planned hours recorded per team (Capacity → planning records, kind 'planned'). Team leads record them monthly and update them when scope or staffing changes materially." },
        forecast: { available: false, reason: "The Forecast page works in story points, which are not converted to hours. A forecast cannot be compared with capacity in hours." },
        historical: { available: false, reason: "No logged-effort source is integrated. Jira estimates and status durations are not effort and are not used." },
      },
      warnings: [...warnMap.entries()].map(([code, w]) => ({ code, message: w.message, teams: [...new Set(w.teams)].sort() })).sort((a, b) => a.code.localeCompare(b.code)),
      freshness: {
        membershipsUpdatedAt: maxIso(computed.map((c) => c.freshness.membershipsUpdatedAt)),
        schedulesUpdatedAt: maxIso(computed.map((c) => c.freshness.schedulesUpdatedAt)),
        adjustmentsUpdatedAt: maxIso(computed.map((c) => c.freshness.adjustmentsUpdatedAt)),
        stale: computed.some((c) => c.freshness.stale),
      },
    },
    scenarioPeople,
  };
}

/** Baseline and hypothetical team rows for the whole period. Read-only: nothing is stored, and the live source records are never touched. */
export async function runWorkforceScenario(ctx: PlanningContext, params: WorkforceParams, ops: ScenarioOp[]) {
  const { view, scenarioPeople } = await computeWorkforce(ctx, params);
  const result = applyScenario(view.teams, scenarioPeople, ops, view.period);
  // Headcount in the scenario totals follows the hypothetical adds and removes; a move changes a team's hours, not the number of people.
  const delta = ops.reduce((n, o) => n + (o.type === "add_headcount" ? o.count : o.type === "remove_headcount" ? -o.count : 0), 0);
  const members = Math.max(0, view.totals.members + delta);
  return {
    period: view.period,
    hypothetical: true as const,
    baseline: { rows: view.teams, totals: view.totals },
    scenario: { rows: result.rows, totals: totalRows(result.rows, members), notes: result.notes, hypotheticalTeams: result.hypotheticalTeams },
  };
}
