import { createHash } from "node:crypto";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/lib/performance/actor";
import type { PerfConfig } from "@/lib/performance/config";
import { loadLeaveDaysInRange } from "@/lib/performance/leave";
import { accountsOf, aliasToPrimary, mergesInScope, remapLeave, resolvePrimary, withoutAliases } from "@/lib/performance/personMerges";
import { loadMerges } from "@/lib/performance/workloadAnalysisStore";
import { can } from "./access";
import { aggregateSquads, ALL_SQUADS, ALL_SQUADS_CONCURRENCY, MAX_ALL_SQUADS, type AllSquadsView, type SquadPart } from "./allSquads";
import { foldMergedAccounts, type MergeStats } from "./mergedAccounts";
import { addDays, computeSquadCapacity, summarizePeople, type AdjustmentRec, type CapacityInput, type MembershipRec, type PersonCapacity, type ScheduleRec, type SquadCapacity } from "./calc";

// Phase 4A read path. AUTHORIZATION IS HERE, at the query: only people in the viewer's visibility scope are ever loaded, so a restricted viewer's
// squad totals are computed from the people they may see and nothing else (and are labelled as such). Names, leave days and per-person figures leave
// this module only for viewers with capacity.view_individual. A squad too small to be anything but a statement about individuals is not reported
// as a figure to viewers without individual access.

/** Same floor the KPI Alerts use for squad figures. */
export const MIN_GROUP_MEMBERS = 3;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const date = (s: string) => new Date(`${s}T00:00:00.000Z`);
const FAR_PAST = "1900-01-01";

export type PlanningContext = {
  user: User;
  visibleIds: number[] | null;
  restricted: boolean;
  people: { id: number; name: string; squad: string | null }[];
  cfg: { useIndonesianHolidays: boolean; indonesianHolidays: string[] };
  /** The full performance config: the same status classification, WIP exclusions and thresholds the rest of the app uses. */
  perf: PerfConfig;
};

export async function planningContext(user: User): Promise<PlanningContext> {
  const ctx = await loadActorContext(user);
  const visible = ctx.visibleIds === null ? ctx.jiraUsers : ctx.jiraUsers.filter((u) => (ctx.visibleIds as number[]).includes(u.id));
  return {
    user,
    visibleIds: ctx.visibleIds,
    restricted: ctx.visibleIds !== null,
    people: visible.map((u) => ({ id: u.id, name: u.name, squad: u.squad })),
    cfg: { useIndonesianHolidays: ctx.cfg.useIndonesianHolidays, indonesianHolidays: ctx.cfg.indonesianHolidays },
    perf: ctx.cfg,
  };
}

/**
 * An explicitly ORGANISATION-WIDE context for authorised system operations (persisting risk evaluations). It is built only after a capability check, is used to
 * READ for the evaluation, and is never returned to or used to render anything for the caller. It does not change the caller's own visibility.
 */
export async function organisationPlanningContext(user: User): Promise<PlanningContext> {
  const ctx = await loadActorContext(user);
  return { user, visibleIds: null, restricted: false, people: ctx.jiraUsers.map((u) => ({ id: u.id, name: u.name, squad: u.squad })), cfg: { useIndonesianHolidays: ctx.cfg.useIndonesianHolidays, indonesianHolidays: ctx.cfg.indonesianHolidays }, perf: ctx.cfg };
}

/** Squads the viewer may pick: those of people they can see (explicit memberships, else roster squad). Nothing about hidden squads. */
export async function listSquads(ctx: PlanningContext): Promise<string[]> {
  const ids = ctx.people.map((p) => p.id);
  const rows = ids.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: ids } }, select: { squad: true }, distinct: ["squad"] });
  const set = new Set<string>(rows.map((r) => r.squad));
  for (const p of ctx.people) if (p.squad) set.add(p.squad);
  set.delete(ALL_SQUADS); // reserved: it is the "All squads" selector, never a squad name
  return [...set].sort((a, b) => a.localeCompare(b));
}

export type DataQualityWarning = { code: string; message: string; count?: number };

export type CapacityView = {
  squad: string;
  period: { start: string; end: string };
  generatedAt: string;
  /** The figures cover only the people this viewer may see. */
  restricted: boolean;
  /** The squad is too small to report as a figure to a viewer without individual access. */
  suppressed: boolean;
  totals: SquadCapacity["totals"] | null;
  flags: string[];
  /** Present only for viewers with capacity.view_individual. */
  people: (PersonCapacity & { name: string; leaveDates?: string[] })[] | null;
  warnings: DataQualityWarning[];
  freshness: { membershipsUpdatedAt: string | null; schedulesUpdatedAt: string | null; adjustmentsUpdatedAt: string | null; leaveRecordedAt: string | null };
  /** Hash of the exact inputs: equal hash = identical result. */
  inputsHash: string;
};

type Loaded = { input: CapacityInput; implied: Set<number>; merge: MergeStats; freshness: CapacityView["freshness"]; regions: string[]; holidayCounts: Record<string, number> };

export async function gather(ctx: PlanningContext, squad: string, start: string, end: string, includeDays: boolean): Promise<Loaded> {
  const visible = new Set(ctx.people.map((p) => p.id));
  const visibleIds = [...visible];
  const explicit = visibleIds.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: visibleIds }, squad, validFrom: { lte: date(end) }, OR: [{ validTo: null }, { validTo: { gte: date(start) } }] }, select: { jiraUserId: true } });
  // A person with two Jira accounts is one person here (see mergedAccounts.ts): only groups wholly inside the viewer's scope are applied.
  const merges = mergesInScope(await loadMerges(), ctx.visibleIds);
  const aliases = aliasToPrimary(merges);
  const accountIds = (ids: number[]) => [...new Set(ids.flatMap((id) => accountsOf(id, merges)))];
  // The roster squad is the person's own (a merged account is not listed on its own).
  const rosterCandidates = withoutAliases(ctx.people, aliases).filter((p) => p.squad === squad).map((p) => p.id);
  const rosterAccounts = accountIds(rosterCandidates);
  const hasAnyRows = rosterAccounts.length === 0 ? [] : await prisma.capacityMembership.findMany({ where: { jiraUserId: { in: rosterAccounts } }, select: { jiraUserId: true }, distinct: ["jiraUserId"] });
  const hasRows = new Set(hasAnyRows.map((r) => resolvePrimary(r.jiraUserId, aliases)));
  // A person with no planning records at all falls back to their roster squad (labelled "roster (implied)"); once any record exists, only records count.
  const implied = new Set(rosterCandidates.filter((id) => !hasRows.has(id)));
  const candidates = [...new Set([...explicit.map((e) => resolvePrimary(e.jiraUserId, aliases)), ...implied])].sort((a, b) => a - b);
  const loadIds = accountIds(candidates); // each person and every account merged into them

  const [mRows, sRows, aRows, leave] = await Promise.all([
    loadIds.length === 0 ? [] : prisma.capacityMembership.findMany({ where: { jiraUserId: { in: loadIds } }, orderBy: { id: "asc" } }),
    loadIds.length === 0 ? [] : prisma.capacitySchedule.findMany({ where: { jiraUserId: { in: loadIds }, validFrom: { lte: date(end) }, OR: [{ validTo: null }, { validTo: { gte: date(start) } }] }, orderBy: { id: "asc" } }),
    loadIds.length === 0 ? [] : prisma.capacityAdjustment.findMany({ where: { jiraUserId: { in: loadIds }, startDate: { lte: date(end) }, endDate: { gte: date(start) } }, orderBy: { id: "asc" } }),
    loadLeaveDaysInRange(loadIds, start, end),
  ]);
  const rawMemberships: MembershipRec[] = mRows.map((m) => ({ id: m.id, jiraUserId: m.jiraUserId, squad: m.squad, allocationPct: m.allocationPct, validFrom: ymd(m.validFrom), validTo: m.validTo ? ymd(m.validTo) : null, source: m.source }));
  for (const id of implied) rawMemberships.push({ id: -id, jiraUserId: id, squad, allocationPct: 100, validFrom: FAR_PAST, validTo: null, source: "roster (implied)" });
  const rawSchedules: ScheduleRec[] = sRows.map((s) => ({ id: s.id, jiraUserId: s.jiraUserId, hoursPerDay: s.hoursPerDay, workDays: s.workDays, holidayRegion: s.holidayRegion, validFrom: ymd(s.validFrom), validTo: s.validTo ? ymd(s.validTo) : null, source: s.source }));
  const rawAdjustments: AdjustmentRec[] = aRows.map((a) => ({ id: a.id, jiraUserId: a.jiraUserId, kind: a.kind as AdjustmentRec["kind"], startDate: ymd(a.startDate), endDate: ymd(a.endDate), hours: a.hours, basis: a.basis as "per_day" | "total", squad: a.squad, projectKey: a.projectKey, label: a.label, justification: a.justification, source: a.source }));

  const { memberships, schedules, adjustments, stats: merge } = foldMergedAccounts({ memberships: rawMemberships, schedules: rawSchedules, adjustments: rawAdjustments }, aliases);

  const regions = [...new Set(schedules.map((s) => s.holidayRegion).filter((r): r is string => !!r))].sort();
  const holidays: Record<string, Set<string>> = {};
  const holidayCounts: Record<string, number> = {};
  if (regions.length > 0) {
    const hRows = await prisma.capacityHoliday.findMany({ where: { region: { in: regions }, onDate: { gte: date(start), lte: date(end) } }, select: { region: true, onDate: true } });
    for (const r of regions) holidays[r] = new Set();
    for (const h of hRows) holidays[h.region].add(ymd(h.onDate));
    // "ID" also reads the Indonesian holiday list already kept in Settings (when that setting is on), so it is not entered twice.
    if (holidays.ID && ctx.cfg.useIndonesianHolidays) for (const d of ctx.cfg.indonesianHolidays) if (d >= start && d <= end) holidays.ID.add(d);
    for (const r of regions) holidayCounts[r] = holidays[r].size;
  }
  const leaveBy: Record<number, string[]> = {};
  for (const l of remapLeave(leave, aliases)) (leaveBy[l.jiraUserId] ??= []).push(l.onDate);
  const max = (xs: Date[]) => (xs.length === 0 ? null : new Date(Math.max(...xs.map((x) => x.getTime()))).toISOString());
  return {
    input: { squad, period: { start, end }, memberships, schedules, holidays, leave: leaveBy, adjustments, includeDays },
    implied,
    merge,
    regions,
    holidayCounts,
    freshness: { membershipsUpdatedAt: max(mRows.map((m) => m.updatedAt)), schedulesUpdatedAt: max(sRows.map((s) => s.updatedAt)), adjustmentsUpdatedAt: max(aRows.map((a) => a.updatedAt)), leaveRecordedAt: null },
  };
}

/** A stable fingerprint of the calculation inputs. */
export function hashInputs(input: CapacityInput): string {
  const norm = {
    squad: input.squad, period: input.period,
    memberships: [...input.memberships].sort((a, b) => a.id - b.id),
    schedules: [...input.schedules].sort((a, b) => a.id - b.id),
    holidays: Object.fromEntries(Object.keys(input.holidays).sort().map((k) => [k, [...input.holidays[k]].sort()])),
    leave: Object.fromEntries(Object.keys(input.leave).sort((a, b) => Number(a) - Number(b)).map((k) => [k, [...new Set(input.leave[Number(k)])].sort()])),
    adjustments: [...input.adjustments].sort((a, b) => a.id - b.id),
  };
  return createHash("sha256").update(JSON.stringify(norm)).digest("hex");
}

export async function loadSquadCapacity(ctx: PlanningContext, squad: string, start: string, end: string, opts: { includeDays?: boolean } = {}): Promise<CapacityView> {
  return (await loadSquadCapacityDetailed(ctx, squad, start, end, opts)).view;
}

/** The squad view plus the raw per-person statuses (server use only: the All-squads aggregate needs them to count distinct people). */
async function loadSquadCapacityDetailed(ctx: PlanningContext, squad: string, start: string, end: string, opts: { includeDays?: boolean } = {}): Promise<{ view: CapacityView; people: PersonCapacity[] }> {
  const individual = can(ctx.user, "capacity.view_individual");
  const g = await gather(ctx, squad, start, end, !!opts.includeDays && individual);
  const result = computeSquadCapacity(g.input);
  const names = new Map(ctx.people.map((p) => [p.id, p.name]));
  const warnings: DataQualityWarning[] = [];
  if (g.implied.size > 0) warnings.push({ code: "roster_implied", message: "Some members come from the roster, not from a capacity membership record.", count: g.implied.size });
  if (result.totals.unknownMembers + result.totals.partialMembers > 0) warnings.push({ code: "unknown_capacity", message: "Some members have no working schedule for part or all of this period; their capacity is Unknown and is not counted as zero.", count: result.totals.unknownMembers + result.totals.partialMembers });
  const noList = g.regions.filter((r) => (g.holidayCounts[r] ?? 0) === 0);
  if (noList.length > 0) warnings.push({ code: "no_holiday_list", message: `No holidays are recorded in this period for region ${noList.join(", ")}; holidays there are not subtracted.`, count: noList.length });
  if (result.flags.includes("cross_squad_allocation_over_100")) warnings.push({ code: "allocation_over_100", message: "Someone is allocated more than 100% across squads; their hours were scaled down so they are not counted twice." });
  if (result.people.some((p) => p.flags.includes("overlapping_schedules"))) warnings.push({ code: "overlapping_schedules", message: "Some people have overlapping schedule records; the most recently effective one was used." });
  if (result.people.some((p) => p.flags.includes("override_applied"))) warnings.push({ code: "override_applied", message: "An authorised manual override replaced computed hours for some people." });
  if (g.merge.accounts > 0) warnings.push({ code: "merged_accounts", message: "Records of merged Jira accounts were counted under the person they are merged into.", count: g.merge.accounts });
  if (g.merge.overlaps > 0) warnings.push({ code: "merged_overlap", message: "A merged account has a schedule or squad membership for dates the person's own record already covers; the person's own record was used and the other was ignored for those dates.", count: g.merge.overlaps });
  if (g.merge.duplicateAdjustments > 0) warnings.push({ code: "merged_duplicate_adjustment", message: "The same adjustment was entered on two merged accounts; it was counted once.", count: g.merge.duplicateAdjustments });
  if (ctx.restricted) warnings.push({ code: "restricted_view", message: "These figures cover only the people your access allows." });

  const small = result.totals.members < MIN_GROUP_MEMBERS;
  const suppressed = !individual && small && result.totals.members > 0;
  const view: CapacityView = {
    squad, period: { start, end }, generatedAt: new Date().toISOString(), restricted: ctx.restricted, suppressed,
    totals: suppressed ? null : result.totals,
    flags: result.flags,
    people: individual ? result.people.map((p) => ({ ...p, name: names.get(p.jiraUserId) ?? "Unknown", ...(opts.includeDays ? { leaveDates: g.input.leave[p.jiraUserId] ? [...new Set(g.input.leave[p.jiraUserId])].sort() : [] } : {}) })) : null,
    warnings,
    freshness: g.freshness,
    inputsHash: hashInputs(g.input),
  };
  return { view, people: result.people };
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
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

/**
 * "All squads": each squad the viewer may list gets exactly the single-squad calculation (so a restricted viewer's figures cover only the people in their
 * scope, and small groups are suppressed for viewers without individual access); the overall figures are the sum of the per-squad figures (see allSquads.ts).
 * At most MAX_ALL_SQUADS squads (alphabetical) are computed per request; if there are more the result says so and is incomplete.
 */
export async function loadAllSquadsCapacity(ctx: PlanningContext, start: string, end: string): Promise<AllSquadsView> {
  const listed = await listSquads(ctx);
  const chosen = listed.slice(0, MAX_ALL_SQUADS);
  const parts = await mapBounded<string, SquadPart>(chosen, ALL_SQUADS_CONCURRENCY, async (squad) => {
    const { view, people } = await loadSquadCapacityDetailed(ctx, squad, start, end);
    const members = people.filter((p) => p.status !== "not_member").length;
    // A squad the viewer may not see figures for contributes no figures, and its people are not counted.
    return { squad, suppressed: view.suppressed, totals: view.totals ?? emptyTotals(members), people: view.suppressed ? [] : people.map((p) => ({ jiraUserId: p.jiraUserId, status: p.status })) };
  });
  const agg = aggregateSquads(parts, { squadCount: listed.length });
  return { all: true, period: { start, end }, generatedAt: new Date().toISOString(), restricted: ctx.restricted, squadCount: listed.length, truncated: listed.length > chosen.length, hiddenSquads: agg.hiddenSquads, squads: agg.squads, totals: agg.totals };
}

function emptyTotals(members: number): SquadCapacity["totals"] {
  return { members, knownMembers: 0, partialMembers: 0, unknownMembers: 0, availableDays: 0, availableHours: 0, nonDeliveryHours: 0, deliveryHours: 0, plannedHours: 0, complete: false, zeroCapacity: false, allocationPct: null, allocationNote: null };
}

export type AllSquadsHeatmap = {
  all: true;
  weeks: { weekStart: string; weekEnd: string }[];
  restricted: boolean;
  /** One row per squad, alphabetical. Entries are null for a week whose group is too small to report. */
  rows: { squad: string; squadWeeks: CapacityHeatmap["squadWeeks"] }[];
  truncated: boolean;
  generatedAt: string;
};

/** Squad-by-week heatmap across every squad the viewer may list (squad totals only; per-person rows are a single-squad feature). */
export async function loadAllSquadsHeatmap(ctx: PlanningContext, start: string, weeks: number): Promise<AllSquadsHeatmap> {
  const listed = await listSquads(ctx);
  const chosen = listed.slice(0, MAX_ALL_SQUADS);
  const maps = await mapBounded(chosen, ALL_SQUADS_CONCURRENCY, (squad) => loadCapacityHeatmap(ctx, squad, start, weeks));
  const first = maps[0];
  const n = Math.max(1, Math.min(MAX_HEATMAP_WEEKS, Math.floor(weeks)));
  const wk = first ? first.weeks : Array.from({ length: n }, (_, w) => ({ weekStart: addDays(start, w * 7), weekEnd: addDays(start, w * 7 + 6) }));
  return { all: true, weeks: wk, restricted: ctx.restricted, rows: maps.map((m) => ({ squad: m.squad, squadWeeks: m.squadWeeks })), truncated: listed.length > chosen.length, generatedAt: new Date().toISOString() };
}

/** Raw inputs and the computed result for server-side consumers (workload, forecast, risks) that apply their own presentation rules. */
export async function computeCapacityForServer(ctx: PlanningContext, squad: string, start: string, end: string) {
  const g = await gather(ctx, squad, start, end, false);
  return { result: computeSquadCapacity(g.input), inputsHash: hashInputs(g.input), implied: g.implied, freshness: g.freshness };
}

// ---------- snapshots ----------

export class SnapshotError extends Error {
  constructor(readonly status: 403 | 422, message: string) {
    super(message);
  }
}

/** Save the current result for a squad and period so later schedule changes cannot rewrite it. Unrestricted viewers only: a restricted viewer would store a partial squad. Idempotent on identical inputs. */
export async function saveSnapshot(ctx: PlanningContext, squad: string, start: string, end: string): Promise<{ id: number; created: boolean }> {
  if (!can(ctx.user, "capacity.snapshot")) throw new SnapshotError(403, "Forbidden.");
  if (ctx.restricted) throw new SnapshotError(403, "A snapshot covers the whole squad, so it can only be saved by someone who can see all of it.");
  const g = await gather(ctx, squad, start, end, false);
  const result = computeSquadCapacity(g.input);
  if (result.totals.members === 0) throw new SnapshotError(422, "There are no members in this period to snapshot.");
  const inputsHash = hashInputs(g.input);
  const names = new Map(ctx.people.map((p) => [p.id, p.name]));
  const existing = await prisma.capacitySnapshot.findUnique({ where: { squad_periodStart_periodEnd_inputsHash: { squad, periodStart: date(start), periodEnd: date(end), inputsHash } }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  const payload = JSON.parse(JSON.stringify({ people: result.people.map((p) => ({ ...p, name: names.get(p.jiraUserId) ?? null })), freshness: g.freshness }));
  try {
    const row = await prisma.$transaction(async (tx) => {
      const r = await tx.capacitySnapshot.create({ data: { squad, periodStart: date(start), periodEnd: date(end), inputsHash, complete: result.totals.complete, payload, createdByUserId: ctx.user.id } });
      await tx.auditLog.create({ data: { userId: ctx.user.id, action: "capacity.snapshot.created", category: "planning", resourceType: "capacity_snapshot", resourceId: String(r.id), afterState: JSON.stringify({ squad, start, end, inputsHash, complete: result.totals.complete }) } });
      return r;
    });
    return { id: row.id, created: true };
  } catch (e) {
    // A concurrent identical save wins the unique index; return that row.
    const again = await prisma.capacitySnapshot.findUnique({ where: { squad_periodStart_periodEnd_inputsHash: { squad, periodStart: date(start), periodEnd: date(end), inputsHash } }, select: { id: true } });
    if (again) return { id: again.id, created: false };
    throw e;
  }
}

export async function listSnapshots(ctx: PlanningContext, squad: string, limit = 24) {
  const individual = can(ctx.user, "capacity.view_individual");
  const rows = await prisma.capacitySnapshot.findMany({ where: { squad }, orderBy: [{ periodStart: "desc" }, { id: "desc" }], take: limit });
  const visible = new Set(ctx.people.map((p) => p.id));
  const out = [];
  for (const r of rows) {
    const stored = (r.payload as unknown as { people: (PersonCapacity & { name: string | null })[] }).people;
    // Re-total from only the people this viewer may see: the stored squad total can include people they must not learn about.
    const mine = ctx.visibleIds === null ? stored : stored.filter((p) => visible.has(p.jiraUserId));
    if (mine.length === 0) continue;
    const { totals } = summarizePeople(mine);
    const suppressed = !individual && totals.members < MIN_GROUP_MEMBERS;
    out.push({ id: r.id, squad: r.squad, periodStart: ymd(r.periodStart), periodEnd: ymd(r.periodEnd), savedAt: r.createdAt.toISOString(), restricted: ctx.restricted, suppressed, totals: suppressed ? null : totals, people: individual ? mine : null });
  }
  return out;
}

/** Per-week delivery capacity for a squad (the heatmap): the inputs are loaded once and re-evaluated for each week, so it costs one load, not one per week. */
export async function loadSquadCapacityWeekly(ctx: PlanningContext, squad: string, start: string, weeks: number) {
  const end = addDays(start, weeks * 7 - 1);
  const g = await gather(ctx, squad, start, end, false);
  const out: { weekStart: string; weekEnd: string; members: number; deliveryHours: number; availableHours: number; complete: boolean }[] = [];
  for (let w = 0; w < weeks; w++) {
    const ws = addDays(start, w * 7);
    const r = computeSquadCapacity({ ...g.input, period: { start: ws, end: addDays(ws, 6) } });
    out.push({ weekStart: ws, weekEnd: addDays(ws, 6), members: r.totals.members, deliveryHours: r.totals.deliveryHours, availableHours: r.totals.availableHours, complete: r.totals.complete });
  }
  return out;
}

export const MAX_HEATMAP_WEEKS = 26;

export type HeatmapPersonCell = { status: PersonCapacity["status"]; availableDays: number; deliveryHours: number; holidayDays: number; leaveDays: number; unknownDays: number };
export type CapacityHeatmap = {
  squad: string;
  weeks: { weekStart: string; weekEnd: string }[];
  restricted: boolean;
  /** Squad totals per week; an entry is null when the week's group is too small to report to a viewer without individual access. */
  squadWeeks: ({ members: number; availableDays: number; deliveryHours: number; complete: boolean } | null)[];
  suppressedWeeks: number;
  /** Only for viewers with capacity.view_individual, in the viewer's visibility scope, sorted by name (never by capacity). */
  people: { jiraUserId: number; name: string; cells: HeatmapPersonCell[] }[] | null;
  generatedAt: string;
};

/**
 * The capacity heatmap: one load, re-evaluated per week. Same visibility rules as the capacity view (only people in the viewer's scope are loaded; per-person
 * rows only with capacity.view_individual; small groups are suppressed otherwise). A person with no schedule is "unknown", never zero.
 */
export async function loadCapacityHeatmap(ctx: PlanningContext, squad: string, start: string, weeks: number): Promise<CapacityHeatmap> {
  const individual = can(ctx.user, "capacity.view_individual");
  const n = Math.max(1, Math.min(MAX_HEATMAP_WEEKS, Math.floor(weeks)));
  const g = await gather(ctx, squad, start, addDays(start, n * 7 - 1), false);
  const names = new Map(ctx.people.map((p) => [p.id, p.name]));
  const wk: CapacityHeatmap["weeks"] = [];
  const squadWeeks: CapacityHeatmap["squadWeeks"] = [];
  const rows = new Map<number, HeatmapPersonCell[]>();
  let suppressedWeeks = 0;
  for (let w = 0; w < n; w++) {
    const ws = addDays(start, w * 7);
    const we = addDays(ws, 6);
    const r = computeSquadCapacity({ ...g.input, period: { start: ws, end: we } });
    wk.push({ weekStart: ws, weekEnd: we });
    const small = !individual && r.totals.members < MIN_GROUP_MEMBERS && r.totals.members > 0;
    if (small) suppressedWeeks++;
    squadWeeks.push(small ? null : { members: r.totals.members, availableDays: r.totals.availableDays, deliveryHours: r.totals.deliveryHours, complete: r.totals.complete });
    if (individual) {
      const seen = new Set<number>();
      for (const p of r.people) {
        seen.add(p.jiraUserId);
        const list = rows.get(p.jiraUserId) ?? [];
        while (list.length < w) list.push(NOT_MEMBER);
        list.push({ status: p.status, availableDays: p.availableDays, deliveryHours: p.deliveryHours, holidayDays: p.holidayDays, leaveDays: p.leaveDays, unknownDays: p.unknownDays });
        rows.set(p.jiraUserId, list);
      }
      for (const [id, list] of rows) if (!seen.has(id)) while (list.length <= w) list.push(NOT_MEMBER);
    }
  }
  const people = individual
    ? [...rows.entries()]
        .map(([id, cells]) => ({ jiraUserId: id, name: names.get(id) ?? "Unknown", cells: (cells.length < n ? [...cells, ...Array(n - cells.length).fill(NOT_MEMBER)] : cells) as HeatmapPersonCell[] }))
        .sort((x, y) => x.name.localeCompare(y.name) || x.jiraUserId - y.jiraUserId)
    : null;
  return { squad, weeks: wk, restricted: ctx.restricted, squadWeeks, suppressedWeeks, people, generatedAt: new Date().toISOString() };
}
const NOT_MEMBER: HeatmapPersonCell = { status: "not_member", availableDays: 0, deliveryHours: 0, holidayDays: 0, leaveDays: 0, unknownDays: 0 };
