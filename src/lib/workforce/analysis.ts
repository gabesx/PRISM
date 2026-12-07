// Workforce Analysis domain layer. PURE: no database, no settings, no clock. Everything here is a function of its arguments, so every figure can be
// reproduced from its inputs and tested without a server. Server wiring (who may see what, loading records) is in load.ts.
//
// It is deliberately separate from Workload Analysis (lib/performance/workloadAnalysis*): it reads none of its tables, rows or hours. Capacity comes from the
// capacity engine (lib/capacity/calc.ts) on explicit schedule / membership / holiday / leave records. See docs/workforce-analysis.md for the full method.
//
//   gross capacity       = scheduled working hours on working days (x share of the team)         [capacity engine: grossHours]
//   unavailable time     = holidays + approved leave on scheduled working days, each date once   [capacity engine: unavailableHours]
//   net available        = gross - unavailable                                                   [capacity engine: availableHours]
//   non-delivery hours   = interviews, training, ... recorded explicitly; shown, never netted silently [capacity engine: nonDeliveryHours]
//   delivery capacity    = net available - non-delivery hours (an authorised override replaces it)  [capacity engine: deliveryHours]
//   committed demand     = planned hours recorded for the team in the period (manual records)    [capacity_adjustments kind=planned]
//   unallocated capacity = delivery capacity - committed demand    (same number as the gap: only when comparable)
//   capacity gap         = delivery capacity - committed demand    (> 0 headroom, < 0 shortfall)
//
// "Unknown", "Incomplete" and "Not comparable" are first-class results. A missing figure is null with a reason, never 0.

import type { PersonCapacity, SquadCapacity } from "@/lib/capacity/calc";
import { addDays, eachDay, isoWeekday, round2 } from "@/lib/capacity/calc";

/** Same floor as lib/capacity/load.ts MIN_GROUP_MEMBERS (kept as a parameter of the functions below so this file stays free of server imports). */
export const DEFAULT_MIN_GROUP = 3;

export type Confidence = "high" | "medium" | "low" | "none";
export type RowStatus = "complete" | "incomplete" | "empty" | "suppressed";

export type Gap =
  | { kind: "value"; hours: number; sign: "headroom" | "shortfall" | "balanced" }
  | { kind: "not_comparable"; reason: GapReason; message: string };
export type GapReason = "suppressed" | "no_members" | "incomplete_capacity" | "no_committed_demand" | "zero_capacity_unknown";

export type TeamRow = {
  team: string;
  period: { start: string; end: string };
  status: RowStatus;
  members: number;
  knownMembers: number;
  /** Share of members whose working schedule covers every day they belong to the team, 0-100. null when there are no members or the row is suppressed. */
  completenessPct: number | null;
  /** All hour figures are null when the row is suppressed (a group too small to report without individual access). When incomplete they are LOWER BOUNDS. */
  grossHours: number | null;
  unavailableHours: number | null;
  netHours: number | null;
  /** Interviews, training and other recorded non-delivery time. Visible, and separate from the gap. */
  nonDeliveryHours: number | null;
  /** Net available minus non-delivery hours: the capacity the gap is measured against. Lower bound when incomplete; null when unknown or suppressed. */
  deliveryHours: number | null;
  /** Planned hours recorded for this team in the period. null = nothing recorded (that is "not recorded", not zero). */
  committedHours: number | null;
  unallocatedHours: number | null;
  gap: Gap;
  confidence: Confidence;
  confidenceReasons: string[];
  /** Provenance labels of every record that fed the row's figures. */
  sources: string[];
};

/** Everything the row builder needs from one team's capacity result (and from the loader's data-quality findings). */
export type TeamInput = {
  team: string;
  period: { start: string; end: string };
  capacity: SquadCapacity;
  /** The viewer may not be told figures for a group this small. */
  suppressed: boolean;
  /** Findings of the loader for this team (implied roster membership, missing holiday list, stale records, ...). Each lowers confidence one notch at most. */
  dataQuality: string[];
};

export function gapOf(deliveryHours: number | null, committedHours: number | null, opts: { complete: boolean; members: number; suppressed?: boolean }): Gap {
  if (opts.suppressed) return { kind: "not_comparable", reason: "suppressed", message: "Too few people in this group to report figures at your access level." };
  if (opts.members === 0) return { kind: "not_comparable", reason: "no_members", message: "No members in this period." };
  if (!opts.complete || deliveryHours == null) return { kind: "not_comparable", reason: "incomplete_capacity", message: "Some members have no working schedule for part of this period, so delivery capacity is a lower bound and cannot be compared with demand." };
  if (committedHours == null) return { kind: "not_comparable", reason: "no_committed_demand", message: "No committed (planned) hours are recorded for this team and period. Demand is unknown, not zero." };
  const hours = round2(deliveryHours - committedHours);
  return { kind: "value", hours, sign: hours > 0 ? "headroom" : hours < 0 ? "shortfall" : "balanced" };
}

export function confidenceOf(t: { status: RowStatus; completenessPct: number | null; hasCommitted: boolean; dataQuality: string[] }): { level: Confidence; reasons: string[] } {
  if (t.status === "suppressed" || t.status === "empty") return { level: "none", reasons: [t.status === "empty" ? "No members." : "Suppressed for your access level."] };
  const reasons: string[] = [];
  if (t.status === "incomplete") reasons.push(`Only ${t.completenessPct ?? 0}% of members have a complete schedule.`);
  if (!t.hasCommitted) reasons.push("No committed demand recorded: the gap cannot be stated.");
  reasons.push(...t.dataQuality);
  // low: capacity incomplete. medium: complete capacity but demand missing or a data-quality finding applies. high: complete, demand recorded, no findings.
  if (t.status === "incomplete") return { level: "low", reasons };
  if (!t.hasCommitted || t.dataQuality.length > 0) return { level: "medium", reasons };
  return { level: "high", reasons: ["Complete schedules and a recorded plan; no data-quality findings."] };
}

export function buildTeamRow(i: TeamInput): TeamRow {
  const t = i.capacity.totals;
  const people = i.capacity.people.filter((p) => p.status !== "not_member");
  const status: RowStatus = i.suppressed ? "suppressed" : t.members === 0 ? "empty" : t.complete ? "complete" : "incomplete";
  const show = status !== "suppressed";
  // No member has a single scheduled day on record: capacity is UNKNOWN, not "at least 0 hours".
  const anyKnown = t.knownMembers + t.partialMembers > 0;
  const gross = show && (anyKnown || t.members === 0) ? round2(people.reduce((s, p) => s + p.grossHours, 0)) : null;
  const unavailable = show && (anyKnown || t.members === 0) ? round2(people.reduce((s, p) => s + p.unavailableHours, 0)) : null;
  const net = show && (anyKnown || t.members === 0) ? t.availableHours : null;
  const delivery = show && (anyKnown || t.members === 0) ? t.deliveryHours : null;
  // Planned hours: 0 recorded means nothing was entered. It is never turned into "zero demand".
  const committed = show && t.plannedHours > 0 ? t.plannedHours : null;
  const completenessPct = show && t.members > 0 ? Math.round((t.knownMembers / t.members) * 100) : null;
  // The gap compares DELIVERY capacity with committed delivery demand: non-delivery hours are shown but kept out of the comparison.
  const gap = gapOf(delivery, committed, { complete: t.complete, members: t.members, suppressed: i.suppressed });
  const conf = confidenceOf({ status, completenessPct, hasCommitted: committed != null, dataQuality: i.dataQuality });
  return {
    team: i.team,
    period: i.period,
    status,
    members: show ? t.members : 0,
    knownMembers: show ? t.knownMembers : 0,
    completenessPct,
    grossHours: gross,
    unavailableHours: unavailable,
    netHours: net,
    nonDeliveryHours: show ? t.nonDeliveryHours : null,
    deliveryHours: delivery,
    committedHours: committed,
    unallocatedHours: gap.kind === "value" ? gap.hours : null,
    gap,
    confidence: conf.level,
    confidenceReasons: conf.reasons,
    sources: show ? [...new Set(people.flatMap((p) => p.sources))].sort() : [],
  };
}

export type RowTotals = {
  teams: number;
  /** Teams whose figures are summed (not suppressed, not empty). */
  reportedTeams: number;
  suppressedTeams: number;
  members: number;
  /** null when no reported team has a known figure (unknown, not zero). Otherwise the sum, a lower bound when `complete` is false. */
  grossHours: number | null;
  unavailableHours: number | null;
  netHours: number | null;
  nonDeliveryHours: number | null;
  deliveryHours: number | null;
  committedHours: number | null;
  /** Sum of the comparable teams' gaps only. null when no team is comparable. */
  gapHours: number | null;
  comparableTeams: number;
  /** True only when every team was reported and complete: otherwise the hours are a lower bound. */
  complete: boolean;
  completenessPct: number | null;
  confidence: Confidence;
};

/** Org totals over a set of team rows. A person split across teams is counted once in `distinctMembers` (supplied), never twice. */
export function totalRows(rows: TeamRow[], distinctMembers: number): RowTotals {
  const reported = rows.filter((r) => r.status === "complete" || r.status === "incomplete");
  const sum = (f: (r: TeamRow) => number | null) => {
    const known = reported.filter((r) => f(r) != null);
    return known.length === 0 ? null : round2(known.reduce((s, r) => s + (f(r) ?? 0), 0));
  };
  const comparable = reported.filter((r) => r.gap.kind === "value");
  const withDemand = reported.filter((r) => r.committedHours != null);
  const known = reported.reduce((s, r) => s + r.knownMembers, 0);
  const memberSlots = reported.reduce((s, r) => s + r.members, 0);
  const suppressed = rows.filter((r) => r.status === "suppressed").length;
  const complete = rows.length > 0 && suppressed === 0 && rows.every((r) => r.status === "complete" || r.status === "empty");
  const rank: Confidence[] = ["none", "low", "medium", "high"];
  const lowest = reported.length === 0 ? "none" : reported.map((r) => r.confidence).reduce((a, b) => (rank.indexOf(a) <= rank.indexOf(b) ? a : b));
  return {
    teams: rows.length,
    reportedTeams: reported.length,
    suppressedTeams: suppressed,
    members: distinctMembers,
    grossHours: sum((r) => r.grossHours),
    unavailableHours: sum((r) => r.unavailableHours),
    netHours: sum((r) => r.netHours),
    nonDeliveryHours: sum((r) => r.nonDeliveryHours),
    deliveryHours: sum((r) => r.deliveryHours),
    committedHours: withDemand.length === 0 ? null : sum((r) => r.committedHours),
    gapHours: comparable.length === 0 ? null : round2(comparable.reduce((s, r) => s + (r.gap.kind === "value" ? r.gap.hours : 0), 0)),
    comparableTeams: comparable.length,
    complete,
    completenessPct: memberSlots === 0 ? null : Math.round((known / memberSlots) * 100),
    confidence: lowest,
  };
}

// ---------- periods ----------

export type Bucket = { start: string; end: string; label: string };

/** Split [start, end] into calendar months or ISO weeks (Mon-Sun), clipped to the period so no day is in two buckets and none is missed. */
export function periodBuckets(start: string, end: string, granularity: "week" | "month"): Bucket[] {
  const out: Bucket[] = [];
  let cur = start;
  while (cur <= end) {
    let stop: string;
    if (granularity === "week") stop = addDays(cur, 7 - isoWeekday(cur));
    else {
      const [y, m] = cur.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      stop = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
    }
    if (stop > end) stop = end;
    out.push({ start: cur, end: stop, label: granularity === "week" ? `${cur} – ${stop}` : cur.slice(0, 7) });
    cur = addDays(stop, 1);
  }
  return out;
}

export const autoGranularity = (start: string, end: string): "week" | "month" => (eachDay(start, end).length <= 70 ? "week" : "month");

// ---------- roles ----------

export type PersonRoleInput = { jiraUserId: number; role: string | null; teams: string[]; netHours: number; status: PersonCapacity["status"] };
export type RoleRow = {
  role: string;
  /** false: no role is declared for these people in the roster (shown as one group, never guessed from Jira activity). */
  declared: boolean;
  people: number | null;
  netHours: number | null;
  unknownPeople: number | null;
  teams: number | null;
  suppressed: boolean;
  /** Teams where exactly one person holds the role. The count is shown to everyone; names only with individual access. */
  singlePersonTeams: number | null;
};

export const UNSPECIFIED_ROLE = "Not declared";

/**
 * Role coverage from the roster's declared role, over distinct people. A group smaller than `minGroup` is suppressed unless the viewer has individual access:
 * a role held by one or two people is a statement about those people.
 */
export function buildRoleRows(people: PersonRoleInput[], opts: { individual: boolean; minGroup?: number }): RoleRow[] {
  const min = opts.minGroup ?? DEFAULT_MIN_GROUP;
  const by = new Map<string, PersonRoleInput[]>();
  for (const p of people) {
    const key = p.role?.trim() || UNSPECIFIED_ROLE;
    (by.get(key) ?? by.set(key, []).get(key)!).push(p);
  }
  const rows: RoleRow[] = [];
  for (const [role, ps] of by) {
    const small = !opts.individual && ps.length < min;
    const perTeam = new Map<string, number>();
    for (const p of ps) for (const t of new Set(p.teams)) perTeam.set(t, (perTeam.get(t) ?? 0) + 1);
    const single = [...perTeam.values()].filter((n) => n === 1).length;
    rows.push({
      role,
      declared: role !== UNSPECIFIED_ROLE,
      people: small ? null : ps.length,
      netHours: small ? null : round2(ps.reduce((s, p) => s + p.netHours, 0)),
      unknownPeople: small ? null : ps.filter((p) => p.status === "unknown" || p.status === "partial").length,
      teams: small ? null : perTeam.size,
      suppressed: small,
      // A single-person-team count for a suppressed group would identify the people: it is only reported when the group itself is reportable.
      singlePersonTeams: small ? null : single,
    });
  }
  return rows.sort((a, b) => (a.role === UNSPECIFIED_ROLE ? 1 : b.role === UNSPECIFIED_ROLE ? -1 : a.role.localeCompare(b.role)));
}

export type RoleTeamCell = { team: string; role: string; people: number | null; suppressed: boolean; singlePerson: boolean | null };

/** Team x role headcount. A cell below the floor is suppressed for a viewer without individual access (so is its single-person flag). */
export function buildRoleTeamCells(people: PersonRoleInput[], opts: { individual: boolean; minGroup?: number }): RoleTeamCell[] {
  const min = opts.minGroup ?? DEFAULT_MIN_GROUP;
  const by = new Map<string, Set<number>>();
  for (const p of people) {
    const role = p.role?.trim() || UNSPECIFIED_ROLE;
    for (const t of new Set(p.teams)) {
      const k = `${t}\u0000${role}`;
      (by.get(k) ?? by.set(k, new Set()).get(k)!).add(p.jiraUserId);
    }
  }
  return [...by.entries()]
    .map(([k, ids]) => {
      const [team, role] = k.split("\u0000");
      const small = !opts.individual && ids.size < min;
      return { team, role, people: small ? null : ids.size, suppressed: small, singlePerson: small ? null : ids.size === 1 };
    })
    .sort((a, b) => a.team.localeCompare(b.team) || a.role.localeCompare(b.role));
}

// ---------- scenarios (hypothetical, in memory, never persisted) ----------

export const MAX_SCENARIO_OPS = 12;

export type ScenarioOp =
  | { type: "add_headcount"; team: string; count: number; hoursPerDay: number; allocationPct: number }
  | { type: "remove_headcount"; team: string; count: number }
  | { type: "move_person"; jiraUserId: number; fromTeam: string; toTeam: string; pct: number }
  | { type: "adjust_demand"; team: string | null; mode: "percent" | "hours"; value: number }
  | { type: "model_leave"; team: string; people: number; days: number; hoursPerDay: number };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown, max = 100): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

export function parseScenarioOps(raw: unknown): { ok: true; ops: ScenarioOp[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: "ops must be a list." };
  if (raw.length === 0) return { ok: false, message: "Add at least one change." };
  if (raw.length > MAX_SCENARIO_OPS) return { ok: false, message: `A scenario has at most ${MAX_SCENARIO_OPS} changes.` };
  const ops: ScenarioOp[] = [];
  for (const [i, o] of raw.entries()) {
    const at = `Change ${i + 1}`;
    if (!o || typeof o !== "object") return { ok: false, message: `${at} is not an object.` };
    const r = o as Record<string, unknown>;
    switch (r.type) {
      case "add_headcount":
        if (!isStr(r.team)) return { ok: false, message: `${at}: choose a team.` };
        if (!Number.isInteger(r.count) || (r.count as number) < 1 || (r.count as number) > 20) return { ok: false, message: `${at}: headcount is a whole number from 1 to 20.` };
        if (!isNum(r.hoursPerDay) || r.hoursPerDay <= 0 || r.hoursPerDay > 12) return { ok: false, message: `${at}: hours per day must be above 0 and at most 12.` };
        if (!isNum(r.allocationPct) || r.allocationPct <= 0 || r.allocationPct > 100) return { ok: false, message: `${at}: allocation must be above 0 and at most 100 %.` };
        ops.push({ type: "add_headcount", team: r.team, count: r.count as number, hoursPerDay: r.hoursPerDay, allocationPct: r.allocationPct });
        break;
      case "remove_headcount":
        if (!isStr(r.team)) return { ok: false, message: `${at}: choose a team.` };
        if (!Number.isInteger(r.count) || (r.count as number) < 1 || (r.count as number) > 20) return { ok: false, message: `${at}: headcount is a whole number from 1 to 20.` };
        ops.push({ type: "remove_headcount", team: r.team, count: r.count as number });
        break;
      case "move_person":
        if (!Number.isInteger(r.jiraUserId) || (r.jiraUserId as number) <= 0) return { ok: false, message: `${at}: choose a person.` };
        if (!isStr(r.fromTeam) || !isStr(r.toTeam)) return { ok: false, message: `${at}: choose both teams.` };
        if (r.fromTeam === r.toTeam) return { ok: false, message: `${at}: the two teams must differ.` };
        if (!isNum(r.pct) || r.pct <= 0 || r.pct > 100) return { ok: false, message: `${at}: the share to move is above 0 and at most 100 %.` };
        ops.push({ type: "move_person", jiraUserId: r.jiraUserId as number, fromTeam: r.fromTeam, toTeam: r.toTeam, pct: r.pct });
        break;
      case "adjust_demand":
        if (!(r.team === null || isStr(r.team))) return { ok: false, message: `${at}: choose a team or all teams.` };
        if (r.mode !== "percent" && r.mode !== "hours") return { ok: false, message: `${at}: mode is percent or hours.` };
        if (!isNum(r.value) || Math.abs(r.value) > (r.mode === "percent" ? 500 : 100000)) return { ok: false, message: `${at}: the demand change is out of range.` };
        ops.push({ type: "adjust_demand", team: r.team as string | null, mode: r.mode, value: r.value });
        break;
      case "model_leave":
        if (!isStr(r.team)) return { ok: false, message: `${at}: choose a team.` };
        if (!Number.isInteger(r.people) || (r.people as number) < 1 || (r.people as number) > 50) return { ok: false, message: `${at}: people is a whole number from 1 to 50.` };
        if (!isNum(r.days) || r.days <= 0 || r.days > 60) return { ok: false, message: `${at}: leave days must be above 0 and at most 60.` };
        if (!isNum(r.hoursPerDay) || r.hoursPerDay <= 0 || r.hoursPerDay > 12) return { ok: false, message: `${at}: hours per day must be above 0 and at most 12.` };
        ops.push({ type: "model_leave", team: r.team, people: r.people as number, days: r.days, hoursPerDay: r.hoursPerDay });
        break;
      default:
        return { ok: false, message: `${at}: unknown change type.` };
    }
  }
  return { ok: true, ops };
}

/** Monday-Friday dates in the period. Hypothetical headcount is modelled on a plain 5-day week: no holidays or leave (the result says so). */
export function weekdaysIn(start: string, end: string): number {
  return eachDay(start, end).filter((d) => isoWeekday(d) <= 5).length;
}

export type ScenarioPerson = { jiraUserId: number; team: string; netHours: number; deliveryHours: number; known: boolean };
export type ScenarioResult = { rows: TeamRow[]; notes: string[]; hypotheticalTeams: string[] };

/**
 * Apply hypothetical changes to a copy of the team rows. The input rows are never mutated and nothing is stored. A change that cannot be applied honestly
 * (unknown capacity, unknown demand, a person who is not visible) is skipped with a note rather than guessed. Every changed row is marked hypothetical via
 * `hypotheticalTeams` and keeps at most the confidence of its baseline, lowered one notch.
 */
export function applyScenario(rows: TeamRow[], people: ScenarioPerson[], ops: ScenarioOp[], period: { start: string; end: string }): ScenarioResult {
  const out = rows.map((r) => ({ ...r }));
  const notes: string[] = [];
  const touched = new Set<string>();
  const find = (team: string) => out.find((r) => r.team === team);
  const days = weekdaysIn(period.start, period.end);
  // A change moves net AND delivery capacity by the same amount (recorded non-delivery hours are assumed unchanged), and the gap is re-derived from delivery capacity.
  const bump = (r: TeamRow, dNet: number, dDelivery: number, committed: number | null) => {
    r.netHours = round2(Math.max(0, (r.netHours ?? 0) + dNet));
    r.deliveryHours = round2(Math.max(0, (r.deliveryHours ?? 0) + dDelivery));
    r.committedHours = committed == null ? null : round2(committed);
    r.gap = gapOf(r.deliveryHours, r.committedHours, { complete: r.status === "complete", members: r.members });
    r.unallocatedHours = r.gap.kind === "value" ? r.gap.hours : null;
  };
  for (const op of ops) {
    if (op.type === "add_headcount") {
      const r = find(op.team);
      if (!r || r.netHours == null || r.deliveryHours == null) { notes.push(`Add headcount to ${op.team}: skipped, the team has no reportable figures.`); continue; }
      const add = op.count * op.hoursPerDay * (op.allocationPct / 100) * days;
      bump(r, add, add, r.committedHours);
      r.members += op.count; r.knownMembers += op.count;
      touched.add(op.team);
      notes.push(`+${op.count} × ${op.hoursPerDay} h/day × ${op.allocationPct}% on ${days} weekdays = +${round2(add)} h for ${op.team} (ignores holidays, leave and ramp-up).`);
    } else if (op.type === "remove_headcount") {
      const r = find(op.team);
      const known = people.filter((p) => p.team === op.team && p.known);
      if (!r || r.netHours == null || r.deliveryHours == null || known.length === 0) { notes.push(`Remove headcount from ${op.team}: skipped, no known per-person capacity (people-level data needs individual access).`); continue; }
      if (op.count > known.length) { notes.push(`Remove headcount from ${op.team}: skipped, only ${known.length} people with known capacity.`); continue; }
      const mean = known.reduce((s, p) => s + p.netHours, 0) / known.length;
      const meanDelivery = known.reduce((s, p) => s + p.deliveryHours, 0) / known.length;
      bump(r, -mean * op.count, -meanDelivery * op.count, r.committedHours);
      r.members = Math.max(0, r.members - op.count); r.knownMembers = Math.max(0, r.knownMembers - op.count);
      touched.add(op.team);
      notes.push(`−${op.count} × the team's average delivery capacity ${round2(meanDelivery)} h = −${round2(meanDelivery * op.count)} h for ${op.team}.`);
    } else if (op.type === "move_person") {
      const person = people.find((p) => p.jiraUserId === op.jiraUserId && p.team === op.fromTeam);
      const from = find(op.fromTeam), to = find(op.toTeam);
      if (!person || !person.known || !from || !to || from.netHours == null || to.netHours == null || from.deliveryHours == null || to.deliveryHours == null) { notes.push("Move person: skipped, the person is not visible with known capacity in both teams' scope."); continue; }
      const moved = person.netHours * (op.pct / 100);
      const movedDelivery = person.deliveryHours * (op.pct / 100);
      bump(from, -moved, -movedDelivery, from.committedHours);
      bump(to, moved, movedDelivery, to.committedHours);
      touched.add(op.fromTeam); touched.add(op.toTeam);
      notes.push(`Moved ${op.pct}% of one person's delivery capacity ${round2(person.deliveryHours)} h = ${round2(movedDelivery)} h from ${op.fromTeam} to ${op.toTeam}.`);
    } else if (op.type === "adjust_demand") {
      const targets = op.team === null ? out : out.filter((r) => r.team === op.team);
      for (const r of targets) {
        if (r.netHours == null || r.deliveryHours == null) continue;
        if (r.committedHours == null) { notes.push(`Adjust demand for ${r.team}: skipped, no committed demand is recorded to adjust.`); continue; }
        const next = op.mode === "percent" ? r.committedHours * (1 + op.value / 100) : r.committedHours + op.value;
        bump(r, 0, 0, Math.max(0, next));
        touched.add(r.team);
      }
      notes.push(`Demand ${op.mode === "percent" ? `${op.value > 0 ? "+" : ""}${op.value}%` : `${op.value > 0 ? "+" : ""}${op.value} h`} applied where a committed figure exists.`);
    } else {
      const r = find(op.team);
      if (!r || r.netHours == null || r.deliveryHours == null) { notes.push(`Leave in ${op.team}: skipped, the team has no reportable figures.`); continue; }
      const lost = op.people * op.days * op.hoursPerDay;
      bump(r, -lost, -lost, r.committedHours);
      touched.add(op.team);
      notes.push(`−${op.people} people × ${op.days} days × ${op.hoursPerDay} h = −${round2(lost)} h for ${op.team}.`);
    }
  }
  // A hypothetical row is never more certain than its baseline.
  for (const r of out) {
    if (!touched.has(r.team)) continue;
    r.confidence = r.confidence === "high" ? "medium" : r.confidence;
    r.confidenceReasons = ["Hypothetical scenario: figures include assumptions that are not source records.", ...r.confidenceReasons];
    r.sources = [...r.sources, "scenario (hypothetical)"];
  }
  return { rows: out, notes, hypotheticalTeams: [...touched].sort() };
}
