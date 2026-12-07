import { prisma } from "@/lib/db";
import { can } from "@/lib/capacity/access";
import { addDays, computeSquadCapacity, type CapacityInput, type Ymd } from "@/lib/capacity/calc";
import { gather, MIN_GROUP_MEMBERS, type PlanningContext } from "@/lib/capacity/load";
import { todayStr } from "@/lib/performance/dates";
import { loadSprintList, loadSprintReport, type Scope } from "@/lib/performance/sprintAnalytics/load";
import type { SprintReport } from "@/lib/performance/sprintAnalytics/metrics";
import { runForecast, type ForecastResult, type SprintObs } from "./engine";
import { applyScenario, parseTarget, readStoredTarget, type ScenarioOp, type StoredTarget } from "./scenario";

// Phase 4C server pipeline. History = the squad's last closed sprints (from the Phase 3 sprint analytics, already visibility-scoped by scopeFor);
// capacity for each past sprint = recomputed from the effective-dated records (so it is stable); target = a Jira sprint or a custom period.
// The scenario is applied to in-memory copies only. Nothing here writes anything.

export type ForecastRequest = {
  squad: string;
  asOf?: Ymd;
  sprintId?: number | null;
  start?: Ymd;
  end?: Ymd;
  /** Custom periods (and overrides) state the demand explicitly; for a sprint it is the points of its not-yet-delivered issues. */
  demandPoints?: number | null;
  ops?: ScenarioOp[];
  historyCount?: number;
};

export type ForecastResponse = {
  squad: string;
  asOf: Ymd;
  generatedAt: string;
  restricted: boolean;
  suppressed: boolean;
  target: { start: Ymd; end: Ymd; sprint: { id: number; name: string; state: string } | null; demandNote: string | null } | null;
  baseline: ForecastResult | null;
  scenario: (ForecastResult & { notes: string[] }) | null;
  history: { id: number; name: string; endDate: Ymd; committedPoints: number | null; deliveredPoints: number | null; deliveryHours: number | null; capacityComplete: boolean; evidence: string }[];
  message: string | null;
};

/** The squad's people the viewer may see: anyone with a capacity membership in it (any date), or on its roster with no planning records. Sprint metrics are limited to their issues. */
export async function squadScope(ctx: PlanningContext, squad: string): Promise<Scope> {
  const visible = ctx.people.map((p) => p.id);
  const rows = visible.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { squad, jiraUserId: { in: visible } }, select: { jiraUserId: true }, distinct: ["jiraUserId"] });
  const anyRows = new Set((visible.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: visible } }, select: { jiraUserId: true }, distinct: ["jiraUserId"] })).map((r) => r.jiraUserId));
  const ids = new Set(rows.map((r) => r.jiraUserId));
  for (const p of ctx.people) if (p.squad === squad && !anyRows.has(p.id)) ids.add(p.id);
  return { allowed: [...ids].sort((a, b) => a - b), squads: [squad] };
}

const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : null);
const weeksOf = (start: Ymd, end: Ymd) => {
  const out: { start: Ymd; end: Ymd }[] = [];
  for (let s = start; s <= end; s = addDays(s, 7)) out.push({ start: s, end: addDays(s, 6) > end ? end : addDays(s, 6) });
  return out;
};

function capacityOf(input: CapacityInput) {
  const total = computeSquadCapacity(input);
  const weekly = weeksOf(input.period.start, input.period.end).map((w) => ({ weekEnd: w.end, hours: computeSquadCapacity({ ...input, period: w }).totals.deliveryHours }));
  return { total, weekly };
}

export async function forecastSquad(ctx: PlanningContext, req: ForecastRequest): Promise<ForecastResponse> {
  const asOf = req.asOf ?? todayStr();
  const out: ForecastResponse = { squad: req.squad, asOf, generatedAt: new Date().toISOString(), restricted: ctx.restricted, suppressed: false, target: null, baseline: null, scenario: null, history: [], message: null };
  const individual = can(ctx.user, "capacity.view_individual");
  const scope = await squadScope(ctx, req.squad);

  // Target period and demand.
  let start = req.start ?? null, end = req.end ?? null;
  let demand: number | null = req.demandPoints ?? null;
  let sprint: ForecastResponse["target"] extends infer T ? (T extends { sprint: infer S } ? S : never) : never = null;
  let demandNote: string | null = null;
  if (req.sprintId != null) {
    const report = await loadSprintReport(scope, {}, req.sprintId, new Date(`${asOf}T12:00:00Z`));
    if (!report || report.issues.length === 0) { out.message = "Sprint not found."; return out; }
    const s = report.sprint;
    if (s.state === "closed") { out.message = "That sprint is already closed; pick an active or future sprint, or a custom period."; return out; }
    sprint = { id: s.id, name: s.name, state: s.state };
    const sStart = dayOf(s.startAt) ?? asOf;
    start = s.state === "active" && sStart < asOf ? asOf : sStart;
    end = dayOf(s.endAt);
    if (!end) { out.message = "That sprint has no end date, so its capacity period is unknown."; return out; }
    if (req.demandPoints == null) {
      const open = report.issues.filter((i) => i.memberAtEnd && i.delivery !== "delivered" && i.delivery !== "cancelled");
      demand = open.reduce((a, i) => a + (i.points ?? 0), 0);
      const unpointed = open.filter((i) => i.points == null).length;
      demandNote = `${s.state === "active" ? "Remaining" : "Planned"} story points of ${open.length} open issue(s)${unpointed ? `; ${unpointed} have no points and count as zero` : ""}.`;
    } else demandNote = "Demand entered by the user.";
  } else if (!start || !end) { out.message = "Choose a sprint or a start and end date."; return out; }
  else demandNote = demand == null ? "No demand was entered." : "Demand entered by the user.";
  if (start! > end!) { out.message = "The target period has already ended."; return out; }
  out.target = { start: start!, end: end!, sprint, demandNote };

  // Target capacity (baseline) and the small-squad rule.
  const g = await gather(ctx, req.squad, start!, end!, false);
  const base = capacityOf(g.input);
  if (!individual && base.total.totals.members > 0 && base.total.totals.members < MIN_GROUP_MEMBERS) { out.suppressed = true; out.message = "This squad has too few members to forecast without individual access."; return out; }

  // History: closed sprints, newest first, each with capacity from the records in force then.
  const closed = (await loadSprintList(scope, {}, 60)).filter((s) => s.state === "closed" && s.completeAt && s.startAt).slice(0, req.historyCount ?? 8);
  const history: SprintObs[] = [];
  for (const c of closed) {
    const r: SprintReport | null = await loadSprintReport(scope, {}, c.id, new Date(`${asOf}T12:00:00Z`));
    if (!r) continue;
    const hs = dayOf(c.startAt)!, he = dayOf(c.completeAt)!;
    const cap = he >= hs ? computeSquadCapacity((await gather(ctx, req.squad, hs, he, false)).input) : null;
    history.push({ id: c.id, name: c.name, endDate: he, committedPoints: r.committed.points, deliveredPoints: r.delivered.points, carryOverPoints: r.carryOver.points, deliveryHours: cap && cap.totals.members > 0 ? cap.totals.deliveryHours : null, capacityComplete: !!cap && cap.totals.complete, evidence: r.completionRate.evidence });
  }
  out.history = history.map((h) => ({ id: h.id, name: h.name, endDate: h.endDate, committedPoints: h.committedPoints, deliveredPoints: h.deliveredPoints, deliveryHours: h.deliveryHours, capacityComplete: h.capacityComplete, evidence: h.evidence }));

  const latest = await prisma.jiraIssue.aggregate({ where: { deletedAt: null, ...(ctx.visibleIds === null ? {} : { assigneeId: { in: ctx.visibleIds } }) }, _max: { updatedAt: true } });
  const dataAgeHours = latest._max.updatedAt ? Math.max(0, (Date.parse(`${asOf}T23:59:59Z`) - latest._max.updatedAt.getTime()) / 3_600_000) : null;
  const run = (cap: ReturnType<typeof capacityOf>, demandPoints: number | null) => runForecast({
    asOf, dataAgeHours, history,
    target: { start: start!, end: end!, deliveryHours: cap.total.totals.members === 0 ? null : cap.total.totals.deliveryHours, capacityComplete: cap.total.totals.complete, weeklyHours: cap.weekly, demandPoints },
  });
  out.baseline = run(base, demand);
  if (req.ops && req.ops.length > 0) {
    const applied = applyScenario(g.input, demand, req.ops);
    out.scenario = { ...run(capacityOf(applied.input), applied.demandPoints), notes: applied.notes };
  }
  return out;
}

// ---------- saved scenarios (operations only) ----------

export class ScenarioError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
  }
}
const opPeople = (ops: ScenarioOp[]) => ops.flatMap((o) => ("jiraUserId" in o ? [o.jiraUserId] : []));

/** Ids of the sprints this viewer may see for the squad (those with an issue by a person they may see). A saved sprint target outside this set is not shown or restored. */
async function visibleSprintIds(ctx: PlanningContext, squad: string): Promise<Set<number>> {
  return new Set((await loadSprintList(await squadScope(ctx, squad), {}, 200)).map((s) => s.id));
}

export async function saveScenario(ctx: PlanningContext, input: { squad: string; name: string; target: unknown; ops: ScenarioOp[] }) {
  if (!can(ctx.user, "forecast.save_scenario")) throw new ScenarioError(403, "Forbidden.");
  const name = input.name.trim();
  if (!name || name.length > 100) throw new ScenarioError(422, "A scenario name of 1 to 100 characters is required.");
  const target = parseTarget(input.target);
  if (!target.ok) throw new ScenarioError(422, target.message);
  if (opPeople(input.ops).some((id) => ctx.visibleIds !== null && !ctx.visibleIds.includes(id))) throw new ScenarioError(404, "Person not found.");
  if (target.target.sprintId !== null && !(await visibleSprintIds(ctx, input.squad)).has(target.target.sprintId)) throw new ScenarioError(404, "Sprint not found.");
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.planningScenario.create({ data: { squad: input.squad, name, target: JSON.parse(JSON.stringify(target.target)), ops: JSON.parse(JSON.stringify(input.ops)), createdByUserId: ctx.user.id } });
      await tx.auditLog.create({ data: { userId: ctx.user.id, action: "forecast.scenario.saved", category: "planning", resourceType: "planning_scenario", resourceId: String(row.id), afterState: JSON.stringify({ squad: input.squad, name, target: target.target, ops: input.ops }) } });
      return { id: row.id, squad: row.squad, name: row.name };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new ScenarioError(409, "A scenario with that name already exists for this squad.");
    throw e;
  }
}

export type SavedScenario = { id: number; squad: string; name: string; target: StoredTarget; ops: ScenarioOp[]; /** Names of the people the operations mention (all visible to the viewer). */ people: Record<number, string>; createdAt: string; mine: boolean };

/**
 * Saved scenarios for a squad the viewer can see. A scenario that refers to a person, or a saved target sprint, outside the viewer's scope is not listed
 * at all. Rows without a versioned target (saved before targets were stored) are listed with target { status: "not_saved" }.
 */
export async function listScenarios(ctx: PlanningContext, squad: string): Promise<SavedScenario[]> {
  const rows = await prisma.planningScenario.findMany({ where: { squad }, orderBy: { id: "desc" }, take: 100 });
  const items = rows.map((r) => { const ops = (Array.isArray(r.ops) ? r.ops : []) as unknown as ScenarioOp[]; return { id: r.id, squad: r.squad, name: r.name, target: readStoredTarget(r.target), ops, people: Object.fromEntries(opPeople(ops).flatMap((id) => { const p = ctx.people.find((x) => x.id === id); return p ? [[id, p.name]] : []; })), createdAt: r.createdAt.toISOString(), mine: r.createdByUserId === ctx.user.id }; });
  const needsSprints = items.some((i) => i.target.status === "saved" && i.target.target.sprintId !== null);
  const sprints = needsSprints ? await visibleSprintIds(ctx, squad) : new Set<number>();
  return items.filter((r) => opPeople(r.ops).every((id) => ctx.visibleIds === null || ctx.visibleIds.includes(id)) && !(r.target.status === "saved" && r.target.target.sprintId !== null && !sprints.has(r.target.target.sprintId)));
}

/**
 * People the viewer may pick in the scenario builder: only people in ctx.people (already limited to the viewer's visibility), narrowed to the forecast squad
 * when given. Matches name or email, case-insensitively, but returns only id, name and squad: an email is never returned, and a hidden person never matches.
 */
export async function searchPeople(ctx: PlanningContext, input: { q: string; squad?: string | null }, limit = 20): Promise<{ id: number; name: string; squad: string | null }[]> {
  const q = input.q.trim().toLowerCase().slice(0, 100);
  let allowed = new Set(ctx.people.map((p) => p.id));
  if (input.squad) {
    const inSquad = new Set((await squadScope(ctx, input.squad)).allowed);
    allowed = new Set([...allowed].filter((id) => inSquad.has(id)));
  }
  if (allowed.size === 0) return [];
  const byId = new Map(ctx.people.map((p) => [p.id, p]));
  let ids = [...allowed];
  if (q) {
    const rows = await prisma.jiraUser.findMany({ where: { id: { in: ids }, OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] }, select: { id: true } });
    ids = rows.map((r) => r.id);
  }
  return ids.map((id) => byId.get(id)!).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id).slice(0, Math.min(limit, 20)).map((p) => ({ id: p.id, name: p.name, squad: p.squad }));
}

export async function deleteScenario(ctx: PlanningContext, id: number) {
  await prisma.$transaction(async (tx) => {
    const row = await tx.planningScenario.findUnique({ where: { id } });
    if (!row || !(await listScenarios(ctx, row.squad)).some((s) => s.id === id)) throw new ScenarioError(404, "Scenario not found.");
    if (row.createdByUserId !== ctx.user.id && ctx.user.role !== "admin") throw new ScenarioError(403, "Forbidden.");
    await tx.planningScenario.delete({ where: { id } });
    await tx.auditLog.create({ data: { userId: ctx.user.id, action: "forecast.scenario.deleted", category: "planning", resourceType: "planning_scenario", resourceId: String(id), beforeState: JSON.stringify({ squad: row.squad, name: row.name }) } });
  });
}
