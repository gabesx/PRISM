import { addDays, eachDay, isYmd, MAX_PERIOD_DAYS, type AdjustmentRec, type CapacityInput, type MembershipRec, type ScheduleRec, type Ymd } from "@/lib/capacity/calc";

// Phase 4C what-if scenarios. Pure functions over IN-MEMORY copies of the capacity inputs and demand: nothing here can write to a planning record, and the
// same deterministic engines (computeSquadCapacity, runForecast) recalculate the result. A scenario is only ever persisted through the separate, authorised
// "save scenario" action, and what is saved is the list of operations, not any change to real records.

export type ScenarioOp =
  | { type: "person_unavailable"; jiraUserId: number; startDate: Ymd; endDate: Ymd }
  | { type: "add_engineers"; count: number; hoursPerDay: number; workDays: number[]; allocationPct: number; holidayRegion: string | null }
  | { type: "allocation_change"; jiraUserId: number; allocationPct: number }
  | { type: "scope_change"; percent: number }
  | { type: "defer_work"; points: number }
  | { type: "dependency_delay"; days: number };

export const MAX_OPS = 12;

export function parseOps(raw: unknown): { ok: true; ops: ScenarioOp[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: "ops must be a list." };
  if (raw.length > MAX_OPS) return { ok: false, message: `At most ${MAX_OPS} changes per scenario.` };
  const ops: ScenarioOp[] = [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
  for (const o of raw) {
    if (!o || typeof o !== "object") return { ok: false, message: "Each change must be an object." };
    const r = o as Record<string, unknown>;
    switch (r.type) {
      case "person_unavailable": {
        const id = int(r.jiraUserId);
        if (id == null || id < 1 || !isYmd(r.startDate) || !isYmd(r.endDate) || r.endDate < r.startDate) return { ok: false, message: "person_unavailable needs a person and a valid date range." };
        if (eachDay(r.startDate, r.endDate).length > MAX_PERIOD_DAYS) return { ok: false, message: "Unavailable range is too long." };
        ops.push({ type: "person_unavailable", jiraUserId: id, startDate: r.startDate, endDate: r.endDate });
        break;
      }
      case "add_engineers": {
        const count = int(r.count), hpd = num(r.hoursPerDay), pct = int(r.allocationPct);
        const days = Array.isArray(r.workDays) ? [...new Set(r.workDays.map(int))] : null;
        if (count == null || count < 1 || count > 20) return { ok: false, message: "add_engineers count must be 1 to 20." };
        if (hpd == null || hpd <= 0 || hpd > 24) return { ok: false, message: "hoursPerDay must be more than 0 and at most 24." };
        if (pct == null || pct < 1 || pct > 100) return { ok: false, message: "allocationPct must be 1 to 100." };
        if (!days || days.length < 1 || days.some((d) => d == null || d < 1 || d > 7)) return { ok: false, message: "workDays must be ISO weekdays 1 to 7." };
        const region = typeof r.holidayRegion === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,4})?$/.test(r.holidayRegion) ? r.holidayRegion.toUpperCase() : null;
        ops.push({ type: "add_engineers", count, hoursPerDay: hpd, workDays: (days as number[]).sort((a, b) => a - b), allocationPct: pct, holidayRegion: region });
        break;
      }
      case "allocation_change": {
        const id = int(r.jiraUserId), pct = int(r.allocationPct);
        if (id == null || id < 1 || pct == null || pct < 1 || pct > 100) return { ok: false, message: "allocation_change needs a person and 1 to 100 %." };
        ops.push({ type: "allocation_change", jiraUserId: id, allocationPct: pct });
        break;
      }
      case "scope_change": {
        const p = num(r.percent);
        if (p == null || p < -100 || p > 500) return { ok: false, message: "scope_change percent must be between -100 and 500." };
        ops.push({ type: "scope_change", percent: p });
        break;
      }
      case "defer_work": {
        const p = num(r.points);
        if (p == null || p < 0 || p > 100000) return { ok: false, message: "defer_work points must be 0 or more." };
        ops.push({ type: "defer_work", points: p });
        break;
      }
      case "dependency_delay": {
        const d = int(r.days);
        if (d == null || d < 1 || d > 90) return { ok: false, message: "dependency_delay days must be 1 to 90." };
        ops.push({ type: "dependency_delay", days: d });
        break;
      }
      default:
        return { ok: false, message: "Unknown scenario change." };
    }
  }
  return { ok: true, ops };
}

export type Applied = { input: CapacityInput; demandPoints: number | null; notes: string[] };

/** Apply operations to deep copies. The arguments are never modified. */
export function applyScenario(input: CapacityInput, demandPoints: number | null, ops: ScenarioOp[]): Applied {
  const memberships: MembershipRec[] = input.memberships.map((m) => ({ ...m }));
  const schedules: ScheduleRec[] = input.schedules.map((s) => ({ ...s, workDays: [...s.workDays] }));
  const adjustments: AdjustmentRec[] = input.adjustments.map((a) => ({ ...a }));
  const leave: Record<number, Set<Ymd>> = {};
  for (const [k, v] of Object.entries(input.leave)) leave[Number(k)] = new Set(v);
  const holidays: Record<string, Set<Ymd>> = {};
  for (const [k, v] of Object.entries(input.holidays)) holidays[k] = new Set(v);
  let demand = demandPoints;
  const notes: string[] = [];
  let synthetic = 0;
  let nextId = -1_000_000;

  for (const op of ops) {
    switch (op.type) {
      case "person_unavailable": {
        const set = (leave[op.jiraUserId] ??= new Set());
        for (const d of eachDay(op.startDate, op.endDate)) set.add(d);
        notes.push(`Person ${op.jiraUserId} unavailable ${op.startDate} to ${op.endDate} (hypothetical).`);
        break;
      }
      case "add_engineers":
        for (let k = 0; k < op.count; k++) {
          const id = -(++synthetic);
          memberships.push({ id: nextId--, jiraUserId: id, squad: input.squad, allocationPct: op.allocationPct, validFrom: "1900-01-01", validTo: null, source: "scenario (hypothetical)" });
          schedules.push({ id: nextId--, jiraUserId: id, hoursPerDay: op.hoursPerDay, workDays: [...op.workDays], holidayRegion: op.holidayRegion, validFrom: "1900-01-01", validTo: null, source: "scenario (hypothetical)" });
        }
        notes.push(`${op.count} hypothetical engineer(s) at ${op.allocationPct}% on ${op.hoursPerDay}h days.`);
        break;
      case "allocation_change":
        for (const m of memberships) if (m.jiraUserId === op.jiraUserId && m.squad === input.squad) m.allocationPct = op.allocationPct;
        notes.push(`Person ${op.jiraUserId} allocated ${op.allocationPct}% to this squad (hypothetical).`);
        break;
      case "scope_change":
        if (demand != null) demand = Math.max(0, Math.round(demand * (1 + op.percent / 100) * 100) / 100);
        notes.push(`Scope ${op.percent >= 0 ? "+" : ""}${op.percent}%.`);
        break;
      case "defer_work":
        if (demand != null) demand = Math.max(0, Math.round((demand - op.points) * 100) / 100);
        notes.push(`${op.points} points deferred.`);
        break;
      case "dependency_delay": {
        // Everyone loses every delivery hour in the first N calendar days: a modelled stall, not a prediction of any real dependency.
        const end = addDays(input.period.start, op.days - 1);
        for (const m of input.memberships.filter((x) => x.squad === input.squad)) {
          adjustments.push({ id: nextId--, jiraUserId: m.jiraUserId, kind: "non_delivery", startDate: input.period.start, endDate: end, hours: 24, basis: "per_day", squad: null, projectKey: null, label: "dependency delay (scenario)", justification: null, source: "scenario (hypothetical)" });
        }
        for (let k = 1; k <= synthetic; k++) adjustments.push({ id: nextId--, jiraUserId: -k, kind: "non_delivery", startDate: input.period.start, endDate: end, hours: 24, basis: "per_day", squad: null, projectKey: null, label: "dependency delay (scenario)", justification: null, source: "scenario (hypothetical)" });
        notes.push(`A dependency stalls all delivery for the first ${op.days} calendar day(s).`);
        break;
      }
    }
  }
  return { input: { ...input, memberships, schedules, adjustments, leave, holidays }, demandPoints: demand, notes };
}

// ---------- the saved target ----------
// A saved scenario stores the target it was built for inside the existing JSON `target` column, tagged with a version. The squad is the row's own column.
// Rows written before this existed carry no (or an untagged) target: they read as "not saved", never as an error.

export const TARGET_VERSION = 1;
export type ScenarioTarget = { v: typeof TARGET_VERSION; sprintId: number | null; start: Ymd | null; end: Ymd | null; demandPoints: number | null; asOf: Ymd | null };
export type StoredTarget = { status: "saved"; target: ScenarioTarget } | { status: "not_saved" };

/** Validates a target from a client (or a stored row). A sprint target needs no dates; a custom period needs both, in order, and within the period limit. */
export function parseTarget(raw: unknown): { ok: true; target: ScenarioTarget } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "A forecast target is required." };
  const r = raw as Record<string, unknown>;
  const empty = (v: unknown) => v === undefined || v === null || v === "";
  let sprintId: number | null = null;
  if (!empty(r.sprintId)) {
    if (typeof r.sprintId !== "number" || !Number.isInteger(r.sprintId) || r.sprintId < 1) return { ok: false, message: "The target sprint is not valid." };
    sprintId = r.sprintId;
  }
  const date = (v: unknown): Ymd | null | undefined => (empty(v) ? null : isYmd(v) ? v : undefined);
  const start = date(r.start), end = date(r.end), asOf = date(r.asOf);
  if (start === undefined || end === undefined || asOf === undefined) return { ok: false, message: "Target dates must be YYYY-MM-DD." };
  let demandPoints: number | null = null;
  if (!empty(r.demandPoints)) {
    if (typeof r.demandPoints !== "number" || !Number.isFinite(r.demandPoints) || r.demandPoints < 0 || r.demandPoints > 1_000_000) return { ok: false, message: "Target demand must be 0 or more." };
    demandPoints = r.demandPoints;
  }
  if (sprintId !== null) return { ok: true, target: { v: TARGET_VERSION, sprintId, start: null, end: null, demandPoints, asOf } };
  if (!start || !end) return { ok: false, message: "Choose a sprint, or a start and end date, for the target." };
  if (end < start) return { ok: false, message: "The target end date is before its start." };
  if (eachDay(start, end).length > MAX_PERIOD_DAYS) return { ok: false, message: "The target period is too long." };
  return { ok: true, target: { v: TARGET_VERSION, sprintId: null, start, end, demandPoints, asOf } };
}

/** Reads the stored JSON: only a row tagged with the current version and passing validation counts as a saved target. */
export function readStoredTarget(raw: unknown): StoredTarget {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).v !== TARGET_VERSION) return { status: "not_saved" };
  const p = parseTarget(raw);
  return p.ok ? { status: "saved", target: p.target } : { status: "not_saved" };
}

/** What the page's state becomes when a saved scenario is loaded: its operations and, if it has one, its target (as URL-state fields). */
export type RestoredScenario = { ops: ScenarioOp[]; target: { squad: string; sprintId: number | null; start: string; end: string; demand: string; asOf: string } | null };
export function restoreScenario(s: { squad: string; ops: unknown; target: StoredTarget }): { ok: true; restored: RestoredScenario } | { ok: false; message: string } {
  const ops = parseOps(s.ops);
  if (!ops.ok) return { ok: false, message: ops.message };
  if (s.target.status !== "saved") return { ok: true, restored: { ops: ops.ops, target: null } };
  const t = s.target.target;
  return { ok: true, restored: { ops: ops.ops, target: { squad: s.squad, sprintId: t.sprintId, start: t.start ?? "", end: t.end ?? "", demand: t.demandPoints === null ? "" : String(t.demandPoints), asOf: t.asOf ?? "" } } };
}
