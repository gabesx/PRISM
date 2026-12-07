// Capacity vs planned effort vs observed In Progress duration (client-safe, pure).
//
// Definitions (see the Workload Analysis page footnote):
//   Available project capacity   real working days x (8 h - 3 h of meetings): weekdays less holidays and leave, from First Join (or 1 Jan)
//                                to Resign Date or today. This is the form's "Available for project works" EXPECTED figure over the days
//                                that really passed; the form's TAKEN figure beside it is the planned effort, not capacity.
//   Planned effort               story points x hours per story point, or the typed override of an epic row (projectRowHours). It is NOT
//                                time-boxed: it is the full effort of every issue created in the year (the form's scope), open or done.
//   Observed In Progress         how long issues sat in an In Progress status. NOT logged work: an issue can sit there untouched.
//     summed                     the issues' durations added up; can exceed the working hours because issues overlap.
//     de-duplicated              the union of the issues' intervals: a moment counts once however many issues were open.
// Every duration is clipped to the reporting period and counted in the mode the page is on (elapsed, a working window, lunch,
// holidays), by the same arithmetic as the rest of the page.

import { APP_TIMEZONE } from "./dates";
import { isInProgressUnknown } from "./inProgressQuality";
import { periodBoundsMs, LUNCH, type Window } from "./workingHours";
import { MEETING_HOURS_PER_DAY, WORK_HOURS_PER_DAY, projectRowHours, windowOf, type ProgressView, type ProjectEntries, type ProjectIssue, type ProjectRow, type WorkSummary } from "./workloadAnalysis";

/** Inclusive local calendar days, YYYY-MM-DD. */
export type EffortPeriod = { from: string; to: string };

const round2 = (n: number): number => Math.round(n * 100) / 100;
const pct = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);

/** Hours a person can give to project work over the days that really passed (weekdays less holidays and leave, minus meetings). */
export const projectCapacityHours = (s: Pick<WorkSummary, "realWorkingDays">): number => s.realWorkingDays * (WORK_HOURS_PER_DAY - MEETING_HOURS_PER_DAY);

/** The period the figures cover, or null when the person has no days in it. */
export const periodOf = (s: Pick<WorkSummary, "from" | "to">): EffortPeriod | null => (s.from && s.to ? { from: s.from, to: s.to } : null);

/** The history behind an issue's In Progress figure can be trusted (it can be clipped and merged). Unknown history is excluded, never counted as zero. */
export const hasKnownHistory = (i: Pick<ProjectIssue, "inProgressQuality" | "inProgressHours">): boolean =>
  i.inProgressQuality !== undefined && i.inProgressQuality !== "incomplete" && !isInProgressUnknown(i.inProgressQuality, i.inProgressHours);

type Span = [number, number];

/** Merge overlapping or touching ranges (sorted by start); the result is disjoint. */
export function mergeRanges(ranges: ReadonlyArray<readonly [number, number]>): Span[] {
  const sorted = ranges.filter(([a, b]) => b > a).map(([a, b]): Span => [a, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Span[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

const total = (ranges: ReadonlyArray<readonly [number, number]>): number => ranges.reduce((n, [a, b]) => n + (b - a), 0);

/** The parts of a [start,end] minute range of a day that count under `view` (inside its window, lunch removed). */
function dayParts(s: number, e: number, w: Window, skipLunch: boolean): Span[] {
  const windows: Span[] = skipLunch
    ? [
        ...(w.startMin < LUNCH.startMin ? [[w.startMin, Math.min(w.endMin, LUNCH.startMin)] as Span] : []),
        ...(w.endMin > LUNCH.endMin ? [[Math.max(w.startMin, LUNCH.endMin), w.endMin] as Span] : []),
      ]
    : [[w.startMin, w.endMin]];
  const out: Span[] = [];
  for (const [a, b] of windows) {
    const from = Math.max(s, a);
    const to = Math.min(e, b);
    if (to > from) out.push([from, to]);
  }
  return out;
}

/**
 * The ranges an issue counts under `view`, inside the period: epoch milliseconds in elapsed mode; in a working mode minutes of a local
 * day, keyed "YYYY-MM-DD" (weekends are already absent, `view.skipDays` holidays are dropped). Null when the mode has no figure (an invalid custom window).
 */
type Counted = { kind: "elapsed"; ranges: Span[] } | { kind: "days"; days: Map<string, Span[]> };

function countedFor(issue: ProjectIssue, view: ProgressView, period: EffortPeriod, tz: string): Counted | null {
  if (view.mode === "elapsed") {
    const [from, to] = periodBoundsMs(period.from, period.to, tz);
    const ranges: Span[] = [];
    for (const [a, b] of issue.inProgressSpans ?? []) {
      const s = Math.max(a, from);
      const e = Math.min(b, to);
      if (e > s) ranges.push([s, e]);
    }
    return { kind: "elapsed", ranges };
  }
  const w = windowOf(view);
  if (!w) return null;
  const days = new Map<string, Span[]>();
  for (const [s, e, day] of issue.inProgressWeekdaySegments ?? []) {
    if (day < period.from || day > period.to || view.skipDays?.has(day)) continue;
    const parts = dayParts(s, e, w, view.skipLunch);
    if (parts.length) days.set(day, [...(days.get(day) ?? []), ...parts]);
  }
  return { kind: "days", days };
}

const unit = (c: Counted): number => (c.kind === "elapsed" ? 3_600_000 : 60);

/** One issue's observed In Progress hours inside the period under `view`; null when the mode has no figure. Unknown history is the caller's to exclude. */
export function issueObservedHours(issue: ProjectIssue, view: ProgressView, period: EffortPeriod, tz: string = APP_TIMEZONE): number | null {
  const c = countedFor(issue, view, period, tz);
  if (!c) return null;
  const sum = c.kind === "elapsed" ? total(mergeRanges(c.ranges)) : [...c.days.values()].reduce((n, r) => n + total(mergeRanges(r)), 0);
  return round2(sum / unit(c));
}

/** The union of the issues' counted ranges, in hours: a moment counts once however many issues were In Progress. Null when the mode has no figure. */
export function observedUnionHours(issues: ReadonlyArray<ProjectIssue>, view: ProgressView, period: EffortPeriod, tz: string = APP_TIMEZONE): number | null {
  const all: Counted[] = [];
  for (const i of issues) {
    const c = countedFor(i, view, period, tz);
    if (!c) return null;
    all.push(c);
  }
  if (all.length === 0) return 0;
  if (view.mode === "elapsed") return round2(total(mergeRanges(all.flatMap((c) => (c.kind === "elapsed" ? c.ranges : [])))) / 3_600_000);
  const byDay = new Map<string, Span[]>();
  for (const c of all) if (c.kind === "days") for (const [d, r] of c.days) byDay.set(d, [...(byDay.get(d) ?? []), ...r]);
  let minutes = 0;
  for (const r of byDay.values()) minutes += total(mergeRanges(r));
  return round2(minutes / 60);
}

/** The rules the page applies to observed duration, which must equal capacity's for a percentage to be comparable. */
export type EffortRules = { skipHolidays: boolean; skipCutiBersama: boolean };

/**
 * The view the capacity comparisons count under: the page's mode, plus the recorded leave days left out (capacity has no hours on leave days),
 * so observed duration follows the same exclusions as capacity. Elapsed is untouched: it stays 24/7 and is never compared with capacity.
 * The legacy per-issue figures keep using the page's own view (they do not skip leave).
 */
export function effortViewOf(view: ProgressView, leaveDates: Iterable<string>): ProgressView {
  if (view.mode === "elapsed") return view;
  const skipDays = new Set<string>(view.skipDays ?? []);
  for (const d of leaveDates) skipDays.add(d);
  return { ...view, skipDays };
}

export type EffortMetrics = {
  /** What the durations are: elapsed (24/7 wall clock) or working time inside a window. Elapsed is never compared with working-hour capacity. */
  basis: "elapsed" | "working";
  storyPoints: number;
  /** Hours per story point from the template (the scale of the form's year). */
  estimatedHoursPerSp: number;
  /** Story points x hours per point, or the typed override of the row: the form's own figure, unchanged. */
  plannedEffortHours: number;
  /**
   * Where the planned effort sits in time, by what the data reliably says. A done issue created inside the period did all its work inside it (it
   * began after the period started and is finished now). An issue that is not done has no planned date (Jira keeps none), so its effort cannot be
   * allocated to any period; a typed override covers a whole epic and cannot be split. The three add up to the planned effort.
   */
  plannedBreakdown: {
    completedInPeriod: { hours: number; issues: number };
    notCompleted: { hours: number; issues: number };
    override: { hours: number; epics: number };
  };
  /** True when all the planned effort is placed inside the period (nothing unresolved, outside it, or typed): only then is it comparable with capacity. */
  plannedPeriodAligned: boolean;
  /** True when an epic's typed override replaces story points x hours per point (for a single epic row). */
  overridden: boolean;
  /** Observed duration over the issues with known history. Null when the mode has no figure (an invalid custom window) or there is no period. */
  summedHours: number | null;
  dedupedHours: number | null;
  /**
   * Summed duration of the COMPLETED issues / their story points. Completed = pointed, known history, done, created within the period, all In Progress
   * time inside the period, and not in an epic with a typed override. The same set as the variance. Null without such issues.
   */
  observedHoursPerSp: number | null;
  /** (summed - planned) / planned over that same completed set, planned = their points x hours per point. Null without such issues. */
  estimateVariancePct: number | null;
  counts: {
    /** Distinct issues (a duplicate record counts once). */
    issues: number;
    knownHistory: number;
    missingHistory: number;
    missingPoints: number;
    /** Pointed issues with known history. */
    pointedKnown: number;
    /** Of those, the completed ones that the hours per point and the variance rest on. */
    comparable: number;
    /** Left out because their epic has a typed effort override. */
    overrideExcluded: number;
    /** Left out because they are not completed within the period (not done, or created or resolved outside it): their duration is not final or not comparable. */
    notCompleted: number;
    /** Left out because part of their In Progress time falls outside the period, so the clipped duration is not the whole. */
    truncated: number;
  };
};

type Item = { issue: ProjectIssue; overridden: boolean };

/**
 * Figures for one set of rows (an epic's one row, or all of a person's). An issue appearing twice (the same key) counts once, in the first
 * place it appears.
 */
export function effortMetrics(args: {
  rows: ReadonlyArray<ProjectRow>;
  entries: ProjectEntries;
  hoursPerSp: number;
  view: ProgressView;
  period: EffortPeriod | null;
  tz?: string;
}): EffortMetrics {
  const { rows, entries, hoursPerSp, view, period } = args;
  const tz = args.tz ?? APP_TIMEZONE;
  const overrideOf = (r: ProjectRow) => entries[r.key]?.hour !== undefined;
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const r of rows) {
    for (const i of r.issues) {
      if (seen.has(i.key)) continue;
      seen.add(i.key);
      items.push({ issue: i, overridden: overrideOf(r) });
    }
  }
  const bounds = period ? periodBoundsMs(period.from, period.to, tz) : null;
  /**
   * Done, created inside the period (so it began after the period started), and not resolved after it ended when Jira says when. A done issue's work
   * ended before now, so all of it lies inside the period. The resolution date is only a check: most Done issues have none.
   */
  const placedInPeriod = (i: ProjectIssue): boolean =>
    !!period && !!i.done && !!i.createdDate && i.createdDate >= period.from && i.createdDate <= period.to && (!i.resolvedDate || (i.resolvedDate >= period.from && i.resolvedDate <= period.to));
  /** All the issue's In Progress time lies inside the period, so clipping lost nothing. */
  const contained = (i: ProjectIssue): boolean => !bounds || (i.inProgressSpans ?? []).every(([a, b]) => a >= bounds[0] && b <= bounds[1]);

  const known = items.filter((x) => hasKnownHistory(x.issue));
  const pointedKnown = known.filter((x) => x.issue.storyPoints > 0);
  const nonOverride = pointedKnown.filter((x) => !x.overridden);
  const comparable = nonOverride.filter((x) => placedInPeriod(x.issue) && contained(x.issue));
  const notCompleted = nonOverride.filter((x) => !placedInPeriod(x.issue));
  const truncated = nonOverride.filter((x) => placedInPeriod(x.issue) && !contained(x.issue));

  const hours = (xs: Item[]): number | null => {
    if (!period) return null;
    let n = 0;
    for (const x of xs) {
      const h = issueObservedHours(x.issue, view, period, tz);
      if (h === null) return null;
      n += h;
    }
    return round2(n);
  };
  const summed = hours(known);
  const deduped = period ? observedUnionHours(known.map((x) => x.issue), view, period, tz) : null;
  const comparableHours = hours(comparable);
  const comparableSp = comparable.reduce((n, x) => n + x.issue.storyPoints, 0);
  const comparablePlanned = round2(comparableSp * hoursPerSp);
  const planned = round2(rows.reduce((n, r) => n + projectRowHours(r, entries, hoursPerSp), 0));

  // Planned effort by where the dates place it. Issues in a typed-override epic have no issue-level effort, so the epic's typed hours stand alone.
  const effortOf = (x: Item) => x.issue.storyPoints * hoursPerSp;
  const plain = items.filter((x) => !x.overridden);
  const completedPlain = plain.filter((x) => placedInPeriod(x.issue));
  const otherPlain = plain.filter((x) => !placedInPeriod(x.issue));
  const overrideRows = rows.filter(overrideOf);
  const breakdown = {
    completedInPeriod: { hours: round2(completedPlain.reduce((n, x) => n + effortOf(x), 0)), issues: completedPlain.filter((x) => x.issue.storyPoints > 0).length },
    notCompleted: { hours: round2(otherPlain.reduce((n, x) => n + effortOf(x), 0)), issues: otherPlain.filter((x) => x.issue.storyPoints > 0).length },
    override: { hours: round2(overrideRows.reduce((n, r) => n + projectRowHours(r, entries, hoursPerSp), 0)), epics: overrideRows.length },
  };

  return {
    basis: view.mode === "elapsed" ? "elapsed" : "working",
    storyPoints: round2(rows.reduce((n, r) => n + r.storyPoints, 0)),
    estimatedHoursPerSp: hoursPerSp,
    plannedEffortHours: planned,
    plannedBreakdown: breakdown,
    plannedPeriodAligned: !!period && breakdown.notCompleted.hours === 0 && breakdown.override.hours === 0,
    overridden: rows.length === 1 && overrideOf(rows[0]),
    summedHours: summed,
    dedupedHours: deduped,
    observedHoursPerSp: comparableHours !== null && comparableSp > 0 ? round2(comparableHours / comparableSp) : null,
    estimateVariancePct: comparableHours !== null && comparablePlanned > 0 ? Math.round(((comparableHours - comparablePlanned) / comparablePlanned) * 1000) / 10 : null,
    counts: {
      issues: items.length,
      knownHistory: known.length,
      missingHistory: items.length - known.length,
      missingPoints: items.filter((x) => !(x.issue.storyPoints > 0)).length,
      pointedKnown: pointedKnown.length,
      comparable: comparable.length,
      overrideExcluded: pointedKnown.length - nonOverride.length,
      notCompleted: notCompleted.length,
      truncated: truncated.length,
    },
  };
}

export type CapacityWarning =
  | "plannedDemandOver100"
  | "plannedNotPeriodAligned"
  | "periodNarrowerThanScope"
  | "coverageElapsed"
  | "coverageHolidaysCounted"
  | "coverageCutiSkipped"
  | "observedOverCapacity"
  | "incompleteHistory"
  | "noCapacity"
  | "noPeriod"
  | "invalidWindow";

export type CapacityEffort = EffortMetrics & {
  capacityHours: number;
  /**
   * PLANNED DEMAND / CAPACITY: all planned effort (open issues and typed overrides included) ÷ capacity. A planning comparison, not utilisation. Always
   * produced when capacity exists; `plannedPeriodAligned` and the warnings say how far the planned effort can be tied to the capacity period.
   */
  plannedDemandPct: number | null;
  /**
   * COMPLETED PLANNED EFFORT / CAPACITY: the planned effort of done issues created inside the period (`plannedBreakdown.completedInPeriod`) ÷ capacity.
   * Completed estimated demand, not work performed; not productivity and not utilisation. Typed overrides are not in it (they cannot be classified).
   */
  completedPlannedPct: number | null;
  /** De-duplicated observed duration / capacity. Null unless observed follows the same rules as capacity (working mode, holidays skipped, cuti bersama counted, recorded leave left out). */
  observedCoveragePct: number | null;
  warnings: CapacityWarning[];
};

/**
 * The person's figures. A percentage is produced only when its two sides cover the same period, population and working-hour rules; otherwise it is
 * null and a warning says which condition fails. Callers pass the view from `effortViewOf` (recorded leave left out) and the page's holiday rules.
 */
export function capacityEffort(
  args: Parameters<typeof effortMetrics>[0] & {
    capacityHours: number;
    rules: EffortRules;
    /** The days the form's issues come from (creation date within the year up to today). When the capacity period is narrower, planned effort covers more than capacity does. */
    scope?: EffortPeriod;
  }
): CapacityEffort {
  const m = effortMetrics(args);
  const cap = Math.max(0, args.capacityHours);
  const warnings: CapacityWarning[] = [];
  if (!args.period) warnings.push("noPeriod");
  if (cap <= 0) warnings.push("noCapacity");
  const invalidWindow = args.view.mode === "custom" && !windowOf(args.view);
  if (invalidWindow) warnings.push("invalidWindow");

  // Planned demand and completed planned effort are planning comparisons, always shown with capacity. Caveats are warnings, never a silent drop and
  // never a proportional allocation (the data place only done issues created in the period; see the contract).
  const plannedDemandPct = args.period ? pct(m.plannedEffortHours, cap) : null;
  const completedPlannedPct = args.period ? pct(m.plannedBreakdown.completedInPeriod.hours, cap) : null;
  if (!m.plannedPeriodAligned && args.period && m.plannedEffortHours > 0) warnings.push("plannedNotPeriodAligned");
  if (args.period && args.scope && (args.period.from > args.scope.from || args.period.to < args.scope.to)) warnings.push("periodNarrowerThanScope");
  if (plannedDemandPct !== null && plannedDemandPct > 100) warnings.push("plannedDemandOver100");

  // Coverage: only when observed follows capacity's rules.
  let coverageOk = m.dedupedHours !== null && cap > 0;
  if (m.basis === "elapsed") {
    coverageOk = false;
    warnings.push("coverageElapsed");
  } else if (!args.rules.skipHolidays) {
    coverageOk = false;
    warnings.push("coverageHolidaysCounted");
  } else if (args.rules.skipCutiBersama) {
    coverageOk = false;
    warnings.push("coverageCutiSkipped");
  }
  const observedCoveragePct = coverageOk && m.dedupedHours !== null ? pct(m.dedupedHours, cap) : null;
  if (coverageOk && m.dedupedHours !== null && m.dedupedHours > cap) warnings.push("observedOverCapacity");
  if (m.counts.missingHistory > 0) warnings.push("incompleteHistory");
  return { ...m, capacityHours: round2(cap), plannedDemandPct, completedPlannedPct, observedCoveragePct, warnings };
}
