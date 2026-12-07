// Workload Trend Analysis: monthly utilisation per engineer (client-safe, pure, no clock: `today` is an input).
//
// FORMULA (one, documented, built only from the page's existing pieces; no new workload definition):
//
//   Utilisation(engineer, month) = Observed In Progress hours / Available project capacity hours x 100
//
//   Numerator    "Observed In Progress hours": the de-duplicated union (`observedUnionHours`) of the engineer's issues' In Progress intervals,
//                clipped to the month (and to the engineer's employment and to today), counted in the page's working-hours mode, with recorded
//                leave days left out. Only issues with COMPLETE stored status history count (`hasKnownHistory`, which already excludes the stale
//                histories of PR #244). It is the same figure the person form's "Observed time coverage" uses, cut per month. It is time spent in
//                an In Progress status, NOT logged effort and NOT planned effort.
//   Denominator  "Available project capacity": realWorkingDays x (8 h - 3 h meetings), from `workSummary` / `projectCapacityHours`, run for the
//                month: weekdays of the month, less red-day public holidays and recorded leave, from First Join (or the 1st) to Resign Date
//                (or the month end, or today).
//
// WHY NOT PLANNED EFFORT: story points x hours per point (and typed epic overrides) cannot be placed in a month. Jira keeps no planned dates
// and an issue's effort cannot be split over the months it was open; docs/workload-capacity-effort.md section 3 rules any allocation out, so
// none is invented here. Planned effort therefore never enters this module and the chart never mixes it with observed time.
//
// POPULATION: the issues of the form's scope (created in the selected year). Work done in the year on an issue created earlier is not
// visible, so every figure is a lower bound (same caveat as the person form).
//
// A value that cannot be computed is N/A with a reason (`CellStatus`), never 0.

import { effortViewOf, hasKnownHistory, observedUnionHours, periodOf, projectCapacityHours, type EffortRules } from "./capacityEffort";
import { windowOf, workSummary, type ProgressView, type ProjectIssue } from "./workloadAnalysis";
import { OVER_ALLOCATED_PCT, UNDER_ALLOCATED_PCT } from "@/lib/workload/distribution";

/**
 * The utilisation bands, centralised. Reused from the Workload distribution module (the app already has this pattern), so the two pages agree.
 *   above capacity      > OVER_CAPACITY_PCT   ("High recorded utilization")
 *   within capacity     UNDER..OVER           ("Within available capacity")
 *   available capacity  < UNDER_CAPACITY_PCT  ("Available capacity"): a statement about recorded time, not about performance or activity.
 */
export const OVER_CAPACITY_PCT = OVER_ALLOCATED_PCT;
export const UNDER_CAPACITY_PCT = UNDER_ALLOCATED_PCT;

/**
 * Trend direction, deterministic: a least-squares line through the engineer's valid MONTHLY percentages (x = calendar month number, so a gap
 * counts as a gap). A direction is only named when ALL hold; otherwise it is "stable" (or "insufficient" under minMonths points):
 *   at least `minMonths` valid months,
 *   |slope| >= `minSlopePp` percentage points per month (2 pp x 11 months = 22 pp over a year),
 *   R^2 >= `minR2`, so one spike does not make a trend.
 */
export const TREND_RULE = { minMonths: 4, minSlopePp: 2, minR2: 0.25 } as const;

const pad = (n: number): string => String(n).padStart(2, "0");
const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export type TrendMember = {
  id: number;
  name: string;
  squad?: string;
  tribe?: string;
  /** YYYY-MM-DD, "" when unknown. */
  firstJoin: string;
  resignDate: string;
  /** Weekday leave days (YYYY-MM-DD). */
  leaveDates: string[];
};

/**
 * Why a month has (or has not) a percentage.
 *   ok                 a percentage from a complete month
 *   partial_month      the current month, up to today: shown, never part of averages or trends
 *   future             after today: nothing observed yet, not plotted
 *   not_employed       before First Join or after Resign Date
 *   no_capacity        the engineer was employed but every working day was a holiday or leave: the denominator is 0
 *   no_scope_issues    the engineer has no issues in the form's scope at all: there is nothing recorded, so no figure (not a measured 0)
 *   history_incomplete every issue in scope lacks complete status history: unknown, not zero
 *   not_comparable     the page's working-hours choice cannot be compared with capacity (see `comparabilityBlocker`)
 */
export type CellStatus = "ok" | "partial_month" | "future" | "not_employed" | "no_capacity" | "no_scope_issues" | "history_incomplete" | "not_comparable";

export type MonthCell = {
  /** 1-12 */
  month: number;
  from: string;
  to: string;
  status: CellStatus;
  /** Available project capacity of the month, hours (0 when none). */
  capacityHours: number;
  /** Observed In Progress hours (de-duplicated), null when there is no figure. */
  workloadHours: number | null;
  /** workloadHours / capacityHours x 100, 1 decimal; null when N/A. Never capped. */
  pct: number | null;
  /** Issues behind the numerator with complete history / issues that were left out for incomplete history. */
  issues: number;
  unknownHistory: number;
};

/** A cell with a percentage that belongs in averages and trends: a complete month. */
export const isCounted = (c: MonthCell): boolean => c.status === "ok" && c.pct !== null;

export const STATUS_TEXT: Record<CellStatus, string> = {
  ok: "Recorded",
  partial_month: "Month to date",
  future: "Not yet observed",
  not_employed: "Not employed this month",
  no_capacity: "No project capacity (holidays and leave)",
  no_scope_issues: "No issues in scope",
  history_incomplete: "Status history incomplete",
  not_comparable: "Not comparable with capacity",
};

/** Why the page's working-hours choice cannot be set against capacity (the same conditions as the person form's observed coverage), or null. */
export function comparabilityBlocker(view: ProgressView, rules: EffortRules): string | null {
  if (view.mode === "elapsed") return "Elapsed time is 24/7 wall-clock time; it cannot be compared with working-hour capacity. Choose a working-hours mode.";
  if (!windowOf(view)) return "The custom working window is not valid (start must be before end).";
  if (!rules.skipHolidays) return "Public holidays are counted as worked time, but capacity leaves them out. Tick “Skip public holidays”.";
  if (rules.skipCutiBersama) return "Cuti bersama is skipped, but capacity treats it as a working day. Untick “Also cuti bersama”.";
  return null;
}

/** The 12 months of `year`: bounds and where they stand against `today` (YYYY-MM-DD). */
export function monthBounds(year: number, month: number): { from: string; to: string } {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
}

export type CellArgs = {
  member: TrendMember;
  /** The engineer's issues that feed the numerator (already restricted by the project filter). */
  issues: ReadonlyArray<ProjectIssue>;
  /** How many issues the engineer has in the form's scope BEFORE any project filter: 0 means nothing is recorded for them at all. */
  scopeIssueCount: number;
  view: ProgressView;
  rules: EffortRules;
  year: number;
  today: string;
  /** Red-day public holidays (the page's own list). */
  holidays: ReadonlyArray<string>;
};

/** One engineer's 12 monthly cells. */
export function memberMonths(a: CellArgs): MonthCell[] {
  const { member, view, rules, year, today } = a;
  const blocker = comparabilityBlocker(view, rules);
  const effortView = effortViewOf(view, member.leaveDates);
  const known = a.issues.filter(hasKnownHistory);
  const unknown = a.issues.length - known.length;
  const cells: MonthCell[] = [];
  for (let month = 1; month <= 12; month++) {
    const { from, to } = monthBounds(year, month);
    const base = { month, from, to, capacityHours: 0, workloadHours: null, pct: null, issues: 0, unknownHistory: 0 };
    if (from > today) {
      cells.push({ ...base, status: "future" });
      continue;
    }
    // The month's capacity: the existing workSummary run for this month only (First Join / Resign Date narrow it, today caps it).
    const s = workSummary({
      year,
      today,
      firstJoin: [member.firstJoin, from].sort().pop()!,
      resignDate: [member.resignDate || "9999-12-31", to].sort()[0],
      holidays: a.holidays,
      leaveDates: member.leaveDates,
    });
    const period = periodOf(s);
    if (!period) {
      cells.push({ ...base, status: "not_employed" });
      continue;
    }
    const capacityHours = projectCapacityHours(s);
    const partial = today <= to;
    const out = (status: CellStatus, extra: Partial<MonthCell> = {}): MonthCell => ({ ...base, capacityHours, status, ...extra });
    if (capacityHours <= 0) {
      cells.push(out("no_capacity"));
    } else if (blocker) {
      cells.push(out("not_comparable"));
    } else if (a.scopeIssueCount === 0) {
      cells.push(out("no_scope_issues"));
    } else if (known.length === 0 && unknown > 0) {
      cells.push(out("history_incomplete", { unknownHistory: unknown }));
    } else {
      const hours = observedUnionHours(known, effortView, period);
      if (hours === null) cells.push(out("not_comparable"));
      else cells.push(out(partial ? "partial_month" : "ok", { workloadHours: round2(hours), pct: round1((hours / capacityHours) * 100), issues: known.length, unknownHistory: unknown }));
    }
  }
  return cells;
}

export type TrendDirection = "increasing" | "decreasing" | "stable" | "insufficient";
export type TrendResult = { direction: TrendDirection; /** Percentage points per month, null when insufficient. */ slopePp: number | null; r2: number | null };

/** Least-squares trend of (month, pct) points under TREND_RULE. */
export function trendOf(points: ReadonlyArray<{ month: number; pct: number }>): TrendResult {
  const n = points.length;
  if (n < TREND_RULE.minMonths) return { direction: "insufficient", slopePp: null, r2: null };
  const mx = points.reduce((t, p) => t + p.month, 0) / n;
  const my = points.reduce((t, p) => t + p.pct, 0) / n;
  const sxx = points.reduce((t, p) => t + (p.month - mx) ** 2, 0);
  const sxy = points.reduce((t, p) => t + (p.month - mx) * (p.pct - my), 0);
  const syy = points.reduce((t, p) => t + (p.pct - my) ** 2, 0);
  const slope = sxx > 0 ? sxy / sxx : 0;
  const r2 = syy > 0 && sxx > 0 ? (sxy * sxy) / (sxx * syy) : 0;
  const direction: TrendDirection = Math.abs(slope) >= TREND_RULE.minSlopePp && r2 >= TREND_RULE.minR2 ? (slope > 0 ? "increasing" : "decreasing") : "stable";
  return { direction, slopePp: round2(slope), r2: round2(r2) };
}

export type EngineerSummary = {
  id: number;
  name: string;
  squad: string;
  /** Mean of the counted months' percentages (each month weighs the same), null without a counted month. */
  avgPct: number | null;
  peak: { month: number; pct: number } | null;
  lowest: { month: number; pct: number } | null;
  /** Counted months above OVER_CAPACITY_PCT. */
  overMonths: number;
  /** Counted months at or below OVER_CAPACITY_PCT: hours of capacity were left. */
  availableMonths: number;
  trend: TrendResult;
  /** Counted months / complete months in which the engineer was employed (null when none). */
  coveragePct: number | null;
  countedMonths: number;
  eligibleMonths: number;
  /** Largest rise between two consecutive counted months, in percentage points; null under two consecutive counted months. */
  maxIncrease: { fromMonth: number; toMonth: number; pp: number } | null;
  workloadHours: number;
  capacityHours: number;
};

/** Months that count as "eligible" for coverage: complete months the engineer was employed (future, current, not-employed months are not). */
const isEligible = (c: MonthCell): boolean => c.status !== "future" && c.status !== "partial_month" && c.status !== "not_employed";

export function summarize(member: Pick<TrendMember, "id" | "name" | "squad">, cells: ReadonlyArray<MonthCell>): EngineerSummary {
  const counted = cells.filter(isCounted);
  const pts = counted.map((c) => ({ month: c.month, pct: c.pct as number }));
  const eligible = cells.filter(isEligible).length;
  const byPct = [...pts].sort((x, y) => y.pct - x.pct || x.month - y.month);
  const lowOrder = [...pts].sort((x, y) => x.pct - y.pct || x.month - y.month);
  let maxIncrease: EngineerSummary["maxIncrease"] = null;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].month - pts[i - 1].month !== 1) continue;
    const pp = round1(pts[i].pct - pts[i - 1].pct);
    if (pp > 0 && (!maxIncrease || pp > maxIncrease.pp)) maxIncrease = { fromMonth: pts[i - 1].month, toMonth: pts[i].month, pp };
  }
  return {
    id: member.id,
    name: member.name,
    squad: member.squad ?? "",
    avgPct: pts.length ? round1(pts.reduce((t, p) => t + p.pct, 0) / pts.length) : null,
    peak: byPct[0] ?? null,
    lowest: lowOrder[0] ?? null,
    overMonths: pts.filter((p) => p.pct > OVER_CAPACITY_PCT).length,
    availableMonths: pts.filter((p) => p.pct <= OVER_CAPACITY_PCT).length,
    trend: trendOf(pts),
    coveragePct: eligible > 0 ? round1((pts.length / eligible) * 100) : null,
    countedMonths: pts.length,
    eligibleMonths: eligible,
    maxIncrease,
    workloadHours: round2(counted.reduce((t, c) => t + (c.workloadHours ?? 0), 0)),
    capacityHours: round2(counted.reduce((t, c) => t + c.capacityHours, 0)),
  };
}

/**
 * The team line: per month, the selected engineers' hours added up / their capacity added up, over the engineers who have a counted (or, for the
 * current month, month-to-date) value that month. Capacity-weighted, so it is not the mean of percentages.
 */
export function teamMonths(all: ReadonlyArray<ReadonlyArray<MonthCell>>): MonthCell[] {
  return Array.from({ length: 12 }, (_, i) => {
    const column = all.map((cells) => cells[i]).filter((c) => c !== undefined);
    const { from, to } = column[0] ?? { from: "", to: "" };
    const valid = column.filter((c) => (c.status === "ok" || c.status === "partial_month") && c.pct !== null);
    const partial = column.some((c) => c.status === "partial_month");
    const future = column.length > 0 && column.every((c) => c.status === "future");
    const capacityHours = round2(valid.reduce((t, c) => t + c.capacityHours, 0));
    const workloadHours = round2(valid.reduce((t, c) => t + (c.workloadHours ?? 0), 0));
    if (valid.length === 0 || capacityHours <= 0)
      return { month: i + 1, from, to, status: future ? "future" : "no_scope_issues", capacityHours: 0, workloadHours: null, pct: null, issues: 0, unknownHistory: 0 } satisfies MonthCell;
    return {
      month: i + 1,
      from,
      to,
      status: partial ? "partial_month" : "ok",
      capacityHours,
      workloadHours,
      pct: round1((workloadHours / capacityHours) * 100),
      issues: valid.reduce((t, c) => t + c.issues, 0),
      unknownHistory: valid.reduce((t, c) => t + c.unknownHistory, 0),
    } satisfies MonthCell;
  });
}

export type Band = "above" | "within" | "available";
export const bandOf = (pct: number): Band => (pct > OVER_CAPACITY_PCT ? "above" : pct < UNDER_CAPACITY_PCT ? "available" : "within");
export const BAND_TEXT: Record<Band, string> = { above: "High recorded utilization", within: "Within available capacity", available: "Available capacity" };

export type Insights = {
  highestAvg: EngineerSummary | null;
  lowestAvg: EngineerSummary | null;
  mostOverMonths: EngineerSummary | null;
  largestIncrease: { who: EngineerSummary; fromMonth: number; toMonth: number; pp: number } | null;
  /** Engineers per band of their average, and those without a figure. */
  distribution: Record<Band, number> & { noData: number };
  /** Per squad: summed hours / summed capacity of the counted months of its engineers. */
  squads: { squad: string; engineers: number; pct: number | null }[];
};

export function insightsOf(rows: ReadonlyArray<EngineerSummary>): Insights {
  const withAvg = rows.filter((r) => r.avgPct !== null);
  const pick = (better: (a: EngineerSummary, b: EngineerSummary) => boolean, list: EngineerSummary[]) => list.reduce<EngineerSummary | null>((best, r) => (!best || better(r, best) ? r : best), null);
  const distribution = { above: 0, within: 0, available: 0, noData: rows.length - withAvg.length };
  for (const r of withAvg) distribution[bandOf(r.avgPct as number)] += 1;
  const withOver = rows.filter((r) => r.overMonths > 0);
  const increases = rows.filter((r) => r.maxIncrease);
  const largest = increases.reduce<EngineerSummary | null>((best, r) => (!best || (r.maxIncrease?.pp ?? 0) > (best.maxIncrease?.pp ?? 0) ? r : best), null);
  const bySquad = new Map<string, { engineers: number; hours: number; cap: number }>();
  for (const r of rows) {
    const key = r.squad || "No squad";
    const g = bySquad.get(key) ?? { engineers: 0, hours: 0, cap: 0 };
    g.engineers += 1;
    g.hours += r.workloadHours;
    g.cap += r.capacityHours;
    bySquad.set(key, g);
  }
  return {
    highestAvg: pick((a, b) => (a.avgPct as number) > (b.avgPct as number), withAvg),
    lowestAvg: pick((a, b) => (a.avgPct as number) < (b.avgPct as number), withAvg),
    mostOverMonths: pick((a, b) => a.overMonths > b.overMonths, withOver),
    largestIncrease: largest?.maxIncrease ? { who: largest, ...largest.maxIncrease } : null,
    distribution,
    squads: [...bySquad.entries()].map(([squad, g]) => ({ squad, engineers: g.engineers, pct: g.cap > 0 ? round1((g.hours / g.cap) * 100) : null })).sort((a, b) => a.squad.localeCompare(b.squad)),
  };
}

export type TrendRow = { key: string; issues: ReadonlyArray<ProjectIssue & { assigneeId?: number }> };

export type EngineerTrend = { member: TrendMember; cells: MonthCell[]; summary: EngineerSummary };
export type Trend = { engineers: EngineerTrend[]; team: MonthCell[]; insights: Insights; blocker: string | null };

/**
 * Everything the section shows, from the page's data and its filters.
 *   members      the engineers the page's filters leave (tribe, squad, engineer: the server already applied them, so the summary above agrees)
 *   rows         the form's epic rows; each issue carries its `assigneeId`
 *   projectKeys  the Project filter: only these epic rows feed the NUMERATOR. Empty = all. It never changes an engineer's capacity (the
 *                denominator), so a project's utilisation is directly comparable with the overall one: it is the share of the same capacity.
 * An issue key counts once (the first row it appears in).
 */
export function buildTrend(a: { members: ReadonlyArray<TrendMember>; rows: ReadonlyArray<TrendRow>; projectKeys?: ReadonlyArray<string>; view: ProgressView; rules: EffortRules; year: number; today: string; holidays: ReadonlyArray<string> }): Trend {
  const keys = a.projectKeys?.length ? new Set(a.projectKeys) : null;
  const scope = new Map<number, ProjectIssue[]>();
  const chosen = new Map<number, ProjectIssue[]>();
  const seen = new Set<string>();
  for (const r of a.rows) {
    for (const i of r.issues) {
      if (seen.has(i.key) || i.assigneeId === undefined) continue;
      seen.add(i.key);
      (scope.get(i.assigneeId) ?? scope.set(i.assigneeId, []).get(i.assigneeId)!).push(i);
      if (!keys || keys.has(r.key)) (chosen.get(i.assigneeId) ?? chosen.set(i.assigneeId, []).get(i.assigneeId)!).push(i);
    }
  }
  const engineers = a.members.map((member): EngineerTrend => {
    const cells = memberMonths({ member, issues: chosen.get(member.id) ?? [], scopeIssueCount: (scope.get(member.id) ?? []).length, view: a.view, rules: a.rules, year: a.year, today: a.today, holidays: a.holidays });
    return { member, cells, summary: summarize(member, cells) };
  });
  return { engineers, team: teamMonths(engineers.map((e) => e.cells)), insights: insightsOf(engineers.map((e) => e.summary)), blocker: comparabilityBlocker(a.view, a.rules) };
}
