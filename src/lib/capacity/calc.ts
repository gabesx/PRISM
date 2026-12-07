// Phase 4A: the capacity engine. Pure and deterministic: nothing here reads the database, the settings or the clock, so every
// figure can be reproduced from its inputs (see docs/phase4/README.md for the formulas, interpretation and limits).
//
//   available working days = scheduled working days - holidays - approved unavailable (leave) days
//   available hours        = available working days x scheduled hours per day (x the person's share of the squad)
//   delivery hours         = available hours - explicitly allocated non-delivery hours
//   allocation %           = planned allocated hours / delivery hours x 100        (null when it cannot be stated honestly)
//   capacity gap           = demand - capacity                                      (null unless both are in hours)
//
// "Unknown" is a first-class result: a person with no working schedule on a day contributes NOTHING to the totals and is counted as
// unknown, never as zero. A squad total that includes an unknown member is marked incomplete.

export type Ymd = string;

export type MembershipRec = { id: number; jiraUserId: number; squad: string; allocationPct: number; validFrom: Ymd; validTo: Ymd | null; source: string };
export type ScheduleRec = { id: number; jiraUserId: number; hoursPerDay: number; /** ISO weekdays, 1 = Monday .. 7 = Sunday. */ workDays: number[]; holidayRegion: string | null; validFrom: Ymd; validTo: Ymd | null; source: string };
export type AdjustmentKind = "non_delivery" | "override" | "planned";
export type AdjustmentRec = {
  id: number;
  jiraUserId: number;
  kind: AdjustmentKind;
  startDate: Ymd;
  endDate: Ymd;
  hours: number;
  /** non_delivery only. per_day: hours on each available working day. total: hours spread evenly over the available working days of the range. */
  basis: "per_day" | "total";
  squad: string | null;
  projectKey: string | null;
  label: string | null;
  justification: string | null;
  source: string;
};

export type CapacityInput = {
  squad: string;
  period: { start: Ymd; end: Ymd };
  /** Every membership of the people involved, in ANY squad: a person's total share across squads is checked, so nobody is counted twice. */
  memberships: MembershipRec[];
  schedules: ScheduleRec[];
  /** Holiday dates by region code. A region that is absent from this map is not "no holidays": it is unknown (reported as a gap). */
  holidays: Record<string, ReadonlySet<Ymd> | readonly Ymd[]>;
  /** Approved leave days by person. Duplicates and overlapping ranges collapse: a date is subtracted once. */
  leave: Record<number, ReadonlySet<Ymd> | readonly Ymd[]>;
  adjustments: AdjustmentRec[];
  includeDays?: boolean;
};

export type DayState = "available" | "leave" | "holiday" | "non_working" | "unknown" | "not_member";

export type PersonCapacity = {
  jiraUserId: number;
  /** known: every day the person belongs to the squad has a schedule. partial: some do not. unknown: none does. not_member: no membership in the period. */
  status: "known" | "partial" | "unknown" | "not_member";
  memberDays: number;
  scheduledDays: number;
  holidayDays: number;
  leaveDays: number;
  availableDays: number;
  unknownDays: number;
  /** Average share of the person's time given to this squad over the days they belong to it, 0-100. */
  sharePct: number;
  /** Scheduled hours on the person's working days (before holidays and leave), x their share of the squad. Workforce Analysis: gross capacity. */
  grossHours: number;
  /** Hours lost to holidays and approved leave on scheduled working days (each date once), x share. grossHours = availableHours + unavailableHours. */
  unavailableHours: number;
  availableHours: number;
  nonDeliveryHours: number;
  deliveryHours: number;
  /** Hours replaced by an authorised override (already included in deliveryHours); null when none applies. */
  overrideHours: number | null;
  plannedHours: number;
  /** null when it would be fabricated: unknown capacity, zero capacity, or no planned hours recorded. */
  allocationPct: number | null;
  allocationNote: string | null;
  flags: string[];
  /** Provenance labels of every record that fed this figure. */
  sources: string[];
  days?: Record<Ymd, DayState>;
};

export type SquadCapacity = {
  squad: string;
  period: { start: Ymd; end: Ymd };
  people: PersonCapacity[];
  totals: {
    members: number;
    knownMembers: number;
    partialMembers: number;
    unknownMembers: number;
    availableDays: number;
    availableHours: number;
    nonDeliveryHours: number;
    deliveryHours: number;
    plannedHours: number;
    /** True only when every member has a complete schedule: otherwise the hours above are a lower bound, not the capacity. */
    complete: boolean;
    zeroCapacity: boolean;
    allocationPct: number | null;
    allocationNote: string | null;
  };
  flags: string[];
};

export const MAX_PERIOD_DAYS = 400;
export const round2 = (n: number): number => Math.round(n * 100) / 100;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function isYmd(s: unknown): s is Ymd {
  if (typeof s !== "string" || !YMD.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00.000Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}
const toMs = (s: Ymd) => Date.parse(`${s}T00:00:00.000Z`);
const fromMs = (ms: number): Ymd => new Date(ms).toISOString().slice(0, 10);
export function addDays(s: Ymd, n: number): Ymd {
  return fromMs(toMs(s) + n * 86_400_000);
}
export function isoWeekday(s: Ymd): number {
  const d = new Date(toMs(s)).getUTCDay();
  return d === 0 ? 7 : d;
}
export function eachDay(start: Ymd, end: Ymd): Ymd[] {
  const out: Ymd[] = [];
  for (let ms = toMs(start); ms <= toMs(end); ms += 86_400_000) out.push(fromMs(ms));
  return out;
}
const covers = (r: { validFrom: Ymd; validTo: Ymd | null }, d: Ymd) => r.validFrom <= d && (r.validTo === null || d <= r.validTo);
const asSet = (v: ReadonlySet<Ymd> | readonly Ymd[] | undefined): ReadonlySet<Ymd> => (v instanceof Set ? v : new Set(v ?? []));

export function validatePeriod(start: unknown, end: unknown): string | null {
  if (!isYmd(start) || !isYmd(end)) return "Dates must be real calendar dates (YYYY-MM-DD).";
  if (end < start) return "The period ends before it starts.";
  if ((toMs(end) - toMs(start)) / 86_400_000 + 1 > MAX_PERIOD_DAYS) return `A planning period is at most ${MAX_PERIOD_DAYS} days.`;
  return null;
}

type Resolved = { state: DayState; hours: number; /** The schedule's hours for the day even when a holiday or leave removes them (0 when unknown or non-working). */ scheduledHours: number; scheduleSource: string | null; scheduleConflict: boolean };

/** The state of one person on one date, from their schedule, region holidays and leave. Independent of squads. */
function makeDayResolver(input: CapacityInput) {
  const schedulesBy = new Map<number, ScheduleRec[]>();
  for (const s of input.schedules) (schedulesBy.get(s.jiraUserId) ?? schedulesBy.set(s.jiraUserId, []).get(s.jiraUserId)!).push(s);
  const holidayCache = new Map<string, ReadonlySet<Ymd>>();
  const holidaysOf = (region: string | null) => {
    if (!region) return new Set<Ymd>();
    if (!holidayCache.has(region)) holidayCache.set(region, asSet(input.holidays[region]));
    return holidayCache.get(region)!;
  };
  const leaveCache = new Map<number, ReadonlySet<Ymd>>();
  const leaveOf = (id: number) => (leaveCache.get(id) ?? leaveCache.set(id, asSet(input.leave[id])).get(id)!);
  const cache = new Map<string, Resolved>();
  return (id: number, d: Ymd): Resolved => {
    const key = `${id}|${d}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const matching = (schedulesBy.get(id) ?? []).filter((s) => covers(s, d)).sort((a, b) => (a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : b.id - a.id));
    let r: Resolved;
    if (matching.length === 0) r = { state: "unknown", hours: 0, scheduledHours: 0, scheduleSource: null, scheduleConflict: false };
    else {
      const s = matching[0];
      const conflict = matching.length > 1;
      if (!s.workDays.includes(isoWeekday(d))) r = { state: "non_working", hours: 0, scheduledHours: 0, scheduleSource: s.source, scheduleConflict: conflict };
      else if (holidaysOf(s.holidayRegion).has(d)) r = { state: "holiday", hours: 0, scheduledHours: s.hoursPerDay, scheduleSource: s.source, scheduleConflict: conflict };
      else if (leaveOf(id).has(d)) r = { state: "leave", hours: 0, scheduledHours: s.hoursPerDay, scheduleSource: s.source, scheduleConflict: conflict };
      else r = { state: "available", hours: s.hoursPerDay, scheduledHours: s.hoursPerDay, scheduleSource: s.source, scheduleConflict: conflict };
    }
    cache.set(key, r);
    return r;
  };
}

/** Squad capacity for one planning period. See the header for the formulas; docs/phase4/README.md for the edge-case rules. */
export function computeSquadCapacity(input: CapacityInput): SquadCapacity {
  const err = validatePeriod(input.period.start, input.period.end);
  if (err) throw new RangeError(err);
  const days = eachDay(input.period.start, input.period.end);
  const resolve = makeDayResolver(input);

  const membersBy = new Map<number, MembershipRec[]>();
  for (const m of input.memberships) (membersBy.get(m.jiraUserId) ?? membersBy.set(m.jiraUserId, []).get(m.jiraUserId)!).push(m);
  const adjBy = new Map<number, AdjustmentRec[]>();
  for (const a of input.adjustments) (adjBy.get(a.jiraUserId) ?? adjBy.set(a.jiraUserId, []).get(a.jiraUserId)!).push(a);

  // Everyone who belongs to this squad on at least one day of the period.
  const ids = [...membersBy.entries()]
    .filter(([, ms]) => ms.some((m) => m.squad === input.squad && m.validFrom <= input.period.end && (m.validTo === null || m.validTo >= input.period.start)))
    .map(([id]) => id)
    .sort((a, b) => a - b);

  const people: PersonCapacity[] = ids.map((id) => {
    const ms = membersBy.get(id) ?? [];
    const adjs = adjBy.get(id) ?? [];
    const flags = new Set<string>();
    const sources = new Set<string>();
    const dayMap: Record<Ymd, DayState> = {};

    // Non-delivery hours per day. "total" is spread over the person's available days inside the adjustment's own range.
    const nd = adjs.filter((a) => a.kind === "non_delivery");
    const ndPerDay = (a: AdjustmentRec): number => {
      if (a.basis === "per_day") return a.hours;
      const avail = eachDay(a.startDate, a.endDate).filter((d) => resolve(id, d).state === "available").length;
      return avail === 0 ? 0 : a.hours / avail;
    };
    const ndRates = nd.map((a) => ({ a, rate: ndPerDay(a) }));
    for (const a of nd) sources.add(a.source);
    // An override is "this many delivery hours over this range": spread evenly over the person's available working days inside the range.
    const overrides = adjs.filter((a) => a.kind === "override");
    const overrideRates = overrides.map((o) => ({ o, rate: ndPerDay({ ...o, basis: "total" }) }));
    for (const o of overrides) sources.add(o.source);
    const planned = adjs.filter((a) => a.kind === "planned" && (a.squad === null || a.squad === input.squad));

    let memberDays = 0, scheduledDays = 0, holidayDays = 0, leaveDays = 0, availableDays = 0, unknownDays = 0;
    let shareSum = 0, availableHours = 0, unavailableHours = 0, nonDeliveryHours = 0, overrideDelivery = 0, overrideCoveredShare = 0;
    let overridden = false;

    for (const d of days) {
      const here = ms.filter((m) => covers(m, d));
      const mine = here.filter((m) => m.squad === input.squad);
      if (mine.length === 0) {
        if (input.includeDays) dayMap[d] = "not_member";
        continue;
      }
      const total = here.reduce((s, m) => s + m.allocationPct, 0);
      const pct = mine.reduce((s, m) => s + m.allocationPct, 0);
      // Over 100 % across squads: scale every share down proportionally so the person is never counted for more than one person-day.
      const share = (total > 100 ? pct / total : pct / 100);
      if (total > 100) flags.add("allocation_over_100");
      for (const m of mine) sources.add(m.source);
      memberDays++;
      shareSum += share * 100;
      const r = resolve(id, d);
      if (r.scheduleSource) sources.add(r.scheduleSource);
      if (r.scheduleConflict) flags.add("overlapping_schedules");
      if (input.includeDays) dayMap[d] = r.state;
      if (r.state === "unknown") {
        unknownDays++;
        continue;
      }
      if (r.state !== "non_working") scheduledDays++;
      if (r.state === "holiday") holidayDays++;
      if (r.state === "leave") leaveDays++;
      if (r.state === "holiday" || r.state === "leave") unavailableHours += r.scheduledHours * share; // a holiday that is also a leave day is one date, one state: counted once
      if (r.state !== "available") continue;
      availableDays++;
      const gross = r.hours;
      let off = 0;
      for (const { a, rate } of ndRates) if (a.startDate <= d && d <= a.endDate) off += rate;
      off = Math.min(gross, off);
      availableHours += gross * share;
      nonDeliveryHours += off * share;
      // An authorised override replaces the computed delivery hours for the dates it covers (the newest record wins where two overlap).
      const ov = overrideRates.filter(({ o }) => o.startDate <= d && d <= o.endDate).sort((a, b) => b.o.id - a.o.id);
      if (ov.length > 0) {
        overridden = true;
        overrideDelivery += ov[0].rate * share;
        overrideCoveredShare += (gross - off) * share;
      }
    }

    // A planned-hours record is prorated by calendar days when it only partly overlaps the period.
    let plannedHours = 0;
    for (const p of planned) {
      const overlapStart = p.startDate > input.period.start ? p.startDate : input.period.start;
      const overlapEnd = p.endDate < input.period.end ? p.endDate : input.period.end;
      if (overlapEnd < overlapStart) continue;
      plannedHours += p.hours * (eachDay(overlapStart, overlapEnd).length / eachDay(p.startDate, p.endDate).length);
      sources.add(p.source);
    }

    const status: PersonCapacity["status"] = memberDays === 0 ? "not_member" : unknownDays === 0 ? "known" : unknownDays === memberDays ? "unknown" : "partial";
    if (status === "unknown") flags.add("no_schedule");
    else if (status === "partial") flags.add("schedule_gap");
    const baseDelivery = Math.max(0, availableHours - nonDeliveryHours);
    const deliveryHours = overridden ? Math.max(0, baseDelivery - overrideCoveredShare + overrideDelivery) : baseDelivery;
    if (overridden) flags.add("override_applied");
    // Allocation: only with known capacity, more than zero hours, and a recorded plan. Otherwise null with the reason, never 0 or infinity.
    let allocationPct: number | null = null;
    let allocationNote: string | null = null;
    if (status === "unknown" || status === "partial") allocationNote = "Capacity is unknown for some days.";
    else if (status === "not_member") allocationNote = "Not a member of the squad in this period.";
    else if (plannedHours === 0) allocationNote = "No planned hours recorded.";
    else if (deliveryHours <= 0) { allocationNote = "Zero available hours."; flags.add("zero_capacity"); }
    else allocationPct = round2((plannedHours / deliveryHours) * 100);

    return {
      jiraUserId: id,
      status,
      memberDays,
      scheduledDays,
      holidayDays,
      leaveDays,
      availableDays,
      unknownDays,
      sharePct: memberDays === 0 ? 0 : round2(shareSum / memberDays),
      grossHours: round2(availableHours + unavailableHours),
      unavailableHours: round2(unavailableHours),
      availableHours: round2(availableHours),
      nonDeliveryHours: round2(nonDeliveryHours),
      deliveryHours: round2(deliveryHours),
      overrideHours: overridden ? round2(overrideDelivery) : null,
      plannedHours: round2(plannedHours),
      allocationPct,
      allocationNote,
      flags: [...flags].sort(),
      sources: [...sources].sort(),
      ...(input.includeDays ? { days: dayMap } : {}),
    };
  });

  return { squad: input.squad, period: input.period, people, ...summarizePeople(people) };
}

/** Squad totals from a set of people. Also used to re-total a saved snapshot for a viewer who may see only some of its members. */
export function summarizePeople(people: PersonCapacity[]): { totals: SquadCapacity["totals"]; flags: string[] } {
  const squadFlags = new Set<string>();
  const counted = people.filter((p) => p.status !== "not_member");
  const known = counted.filter((p) => p.status === "known");
  const partial = counted.filter((p) => p.status === "partial");
  const unknown = counted.filter((p) => p.status === "unknown");
  const sum = (f: (p: PersonCapacity) => number) => round2(counted.reduce((s, p) => s + f(p), 0));
  const complete = counted.length > 0 && partial.length === 0 && unknown.length === 0;
  const deliveryHours = sum((p) => p.deliveryHours);
  const plannedHours = sum((p) => p.plannedHours);
  if (unknown.length + partial.length > 0) squadFlags.add("incomplete_capacity");
  if (counted.some((p) => p.flags.includes("allocation_over_100"))) squadFlags.add("cross_squad_allocation_over_100");
  if (counted.length === 0) squadFlags.add("no_members");
  let allocationPct: number | null = null;
  let allocationNote: string | null = null;
  if (counted.length === 0) allocationNote = "No members in this period.";
  else if (!complete) allocationNote = "Some members have unknown capacity, so a squad allocation % would be misleading.";
  else if (plannedHours === 0) allocationNote = "No planned hours recorded.";
  else if (deliveryHours <= 0) allocationNote = "Zero available hours.";
  else allocationPct = round2((plannedHours / deliveryHours) * 100);

  return {
    totals: {
      members: counted.length,
      knownMembers: known.length,
      partialMembers: partial.length,
      unknownMembers: unknown.length,
      availableDays: sum((p) => p.availableDays),
      availableHours: sum((p) => p.availableHours),
      nonDeliveryHours: sum((p) => p.nonDeliveryHours),
      deliveryHours,
      plannedHours,
      complete,
      zeroCapacity: complete && deliveryHours <= 0,
      allocationPct,
      allocationNote,
    },
    flags: [...squadFlags].sort(),
  };
}

/** Demand minus capacity, in hours. null unless BOTH are real hour figures: story points are never converted into hours here. */
export function capacityGap(demandHours: number | null | undefined, capacityHours: number | null | undefined): number | null {
  if (demandHours == null || capacityHours == null || !Number.isFinite(demandHours) || !Number.isFinite(capacityHours)) return null;
  return round2(demandHours - capacityHours);
}

/** The first unresolved conflict when adding a membership: someone's share across squads would exceed 100 % on some day. */
export function membershipConflict(existing: MembershipRec[], candidate: Pick<MembershipRec, "jiraUserId" | "allocationPct" | "validFrom" | "validTo" | "squad"> & { id?: number }): { date: Ymd; total: number } | null {
  const others = existing.filter((m) => m.jiraUserId === candidate.jiraUserId && m.id !== candidate.id);
  const boundaries = new Set<Ymd>([candidate.validFrom]);
  for (const m of others) if (m.validFrom >= candidate.validFrom && (candidate.validTo === null || m.validFrom <= candidate.validTo)) boundaries.add(m.validFrom);
  for (const d of [...boundaries].sort()) {
    if (!covers(candidate, d)) continue;
    const total = candidate.allocationPct + others.filter((m) => covers(m, d)).reduce((s, m) => s + m.allocationPct, 0);
    if (total > 100) return { date: d, total };
  }
  return null;
}

/** True when two effective-dated ranges overlap (open end = still current). */
export function rangesOverlap(a: { validFrom: Ymd; validTo: Ymd | null }, b: { validFrom: Ymd; validTo: Ymd | null }): boolean {
  return a.validFrom <= (b.validTo ?? "9999-12-31") && b.validFrom <= (a.validTo ?? "9999-12-31");
}
