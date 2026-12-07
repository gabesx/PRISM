// Phase 4C: the forecast engine. Pure and deterministic: same input, same output, no clock, no database, no randomness, no model.
//
// METHOD ("throughput per delivery hour"). For each past sprint whose capacity was fully known, rate = story points delivered / delivery hours
// available. Over the usable sprints the lowest, median and highest rate give three scenarios. Expected completable points for the target period =
// its delivery hours x each rate. That is an observed ratio applied to a future capacity, NOT a conversion of story points into hours or calendar time:
// the output stays in story points. There are NO confidence intervals: with a handful of sprints the spread of what actually happened is the honest range.
//
// The engine refuses to forecast (status "insufficient_data") when the sample is too small, the target capacity or demand is unknown, or
// nothing comparable exists, and it says why. Missing data never becomes a reassuring number.

import { addDays, capacityGap, type Ymd } from "@/lib/capacity/calc";

export type Evidence = "observed" | "reconstructed" | "inferred" | "incomplete" | "unavailable";
export type SprintObs = {
  id: number;
  name: string;
  endDate: Ymd;
  committedPoints: number | null;
  deliveredPoints: number | null;
  carryOverPoints: number | null;
  /** Delivery hours of the squad over that sprint's dates, from the effective-dated capacity records. null = not computable. */
  deliveryHours: number | null;
  capacityComplete: boolean;
  evidence: Evidence;
};

export type ForecastInput = {
  asOf: Ymd;
  target: {
    start: Ymd;
    end: Ymd;
    deliveryHours: number | null;
    capacityComplete: boolean;
    /** Delivery hours per week inside the target, for projecting when demand would be reached. */
    weeklyHours?: { weekEnd: Ymd; hours: number }[];
    demandPoints: number | null;
    /** Only when demand was planned in HOURS; then (and only then) a capacity gap in hours exists. */
    demandHours?: number | null;
  };
  history: SprintObs[];
  /** Hours since the Jira data was last written; null when unknown. */
  dataAgeHours: number | null;
};

export const MIN_SAMPLE = 3;
export const STRONG_SAMPLE = 6;
export const FRESH_HOURS = 48;
export const IN_LINE_BAND = 0.15;
export const CV_STABLE = 0.25;
export const CV_MODERATE = 0.5;
export const CONFIDENCE_CUTOFFS = { high: 5, medium: 3 } as const;

export type Outlook = "fits_all_scenarios" | "fits_typical" | "needs_best_case" | "exceeds_all_scenarios";
export type ConfidenceLevel = "high" | "medium" | "low" | "insufficient_data";
export type Scenario = { name: "low" | "typical" | "high"; rate: number; completablePoints: number; surplusPoints: number; reachedBy: Ymd | null };

export type ForecastResult = {
  status: "ok" | "insufficient_data";
  reasons: string[];
  method: { name: string; description: string };
  sample: { used: number; excluded: { id: number; name: string; reason: string }[] };
  capacity: { deliveryHours: number | null; complete: boolean; typicalHistoricHours: number | null; vsHistoryPct: number | null };
  demand: { points: number | null; typicalCommittedPoints: number | null; trend: "above" | "below" | "in_line" | null };
  scenarios: Scenario[] | null;
  outlook: Outlook | null;
  carryOver: { lowPoints: number; typicalPoints: number; highPoints: number; basis: string } | null;
  riskWindow: { from: Ymd | null; to: Ymd | null; note: string } | null;
  capacityGapHours: number | null;
  confidence: { level: ConfidenceLevel; score: number | null; maxScore: number; factors: { name: string; points: number; max: number; note: string }[] };
  assumptions: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;
export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

const METHOD = {
  name: "Throughput per delivery hour",
  description: "Story points delivered per available delivery hour in past sprints with fully known capacity, applied to the target period's delivery hours. Output is in story points; no story point is converted into hours or days.",
};

export function runForecast(input: ForecastInput): ForecastResult {
  const { target } = input;
  const reasons: string[] = [];
  const excluded: ForecastResult["sample"]["excluded"] = [];
  const usable: (SprintObs & { rate: number })[] = [];
  for (const h of [...input.history].sort((a, b) => (a.endDate < b.endDate ? -1 : a.endDate > b.endDate ? 1 : a.id - b.id))) {
    if (h.deliveredPoints == null) excluded.push({ id: h.id, name: h.name, reason: "Delivered points are not available for this sprint." });
    else if (h.evidence === "incomplete" || h.evidence === "unavailable") excluded.push({ id: h.id, name: h.name, reason: "Sprint history is incomplete." });
    else if (!h.capacityComplete || h.deliveryHours == null) excluded.push({ id: h.id, name: h.name, reason: "Capacity for that sprint is not fully known." });
    else if (h.deliveryHours <= 0) excluded.push({ id: h.id, name: h.name, reason: "That sprint had no delivery hours." });
    else usable.push({ ...h, rate: h.deliveredPoints / h.deliveryHours });
  }
  if (usable.length < MIN_SAMPLE) reasons.push(`Needs at least ${MIN_SAMPLE} past sprints with complete history and fully known capacity; ${usable.length} found.`);
  if (target.deliveryHours == null) reasons.push("The target period's capacity is unknown.");
  else if (!target.capacityComplete) reasons.push("Some members of the target period have unknown capacity, so its capacity is only a lower bound.");
  else if (target.deliveryHours <= 0) reasons.push("The target period has zero delivery hours.");
  if (target.demandPoints == null) reasons.push("Demand (story points) for the target period is not available.");

  const typicalHours = usable.length ? median(usable.map((u) => u.deliveryHours as number)) : null;
  const committed = usable.filter((u) => u.committedPoints != null).map((u) => u.committedPoints as number);
  const typicalCommitted = committed.length ? median(committed) : null;
  const capacity = {
    deliveryHours: target.deliveryHours,
    complete: target.capacityComplete,
    typicalHistoricHours: typicalHours === null ? null : r2(typicalHours),
    vsHistoryPct: target.deliveryHours != null && typicalHours ? r2((target.deliveryHours / typicalHours - 1) * 100) : null,
  };
  const demandTrend = (() => {
    if (target.demandPoints == null || typicalCommitted == null || typicalCommitted <= 0) return null;
    const ratio = target.demandPoints / typicalCommitted;
    return ratio > 1 + IN_LINE_BAND ? ("above" as const) : ratio < 1 - IN_LINE_BAND ? ("below" as const) : ("in_line" as const);
  })();
  const gap = capacityGap(target.demandHours ?? null, target.deliveryHours);

  const assumptions = [
    "Past sprints are comparable to the target period (same squad, similar work).",
    "Delivery hours come from recorded schedules, holidays, approved leave and explicit non-delivery hours; absent schedules are Unknown, not zero.",
    "Story points are used as recorded; issues without points count as zero points.",
    `The three scenarios are the lowest, median and highest observed rate over ${usable.length} sprint(s); they are not statistical bounds.`,
  ];
  const base = { method: METHOD, sample: { used: usable.length, excluded }, capacity, assumptions, capacityGapHours: gap };
  const factorsFor = (): ForecastResult["confidence"] => ({ level: "insufficient_data", score: null, maxScore: 6, factors: [] });
  if (reasons.length > 0) {
    return { status: "insufficient_data", reasons, ...base, demand: { points: target.demandPoints, typicalCommittedPoints: typicalCommitted, trend: demandTrend }, scenarios: null, outlook: null, carryOver: null, riskWindow: null, confidence: factorsFor() };
  }

  const rates = usable.map((u) => u.rate);
  const picks: { name: Scenario["name"]; rate: number }[] = [{ name: "low", rate: Math.min(...rates) }, { name: "typical", rate: median(rates) }, { name: "high", rate: Math.max(...rates) }];
  const hours = target.deliveryHours as number;
  const demand = target.demandPoints as number;
  const scenarios: Scenario[] = picks.map((p) => {
    let reachedBy: Ymd | null = null;
    if (demand <= 0) reachedBy = target.start;
    else if (target.weeklyHours) {
      let cum = 0;
      for (const w of [...target.weeklyHours].sort((a, b) => (a.weekEnd < b.weekEnd ? -1 : 1))) {
        cum += w.hours;
        if (cum * p.rate >= demand) { reachedBy = w.weekEnd; break; }
      }
    }
    return { name: p.name, rate: r2(p.rate * 1000) / 1000, completablePoints: r2(hours * p.rate), surplusPoints: r2(hours * p.rate - demand), reachedBy };
  });
  const [low, typ, high] = scenarios;
  const outlook: Outlook = low.surplusPoints >= 0 ? "fits_all_scenarios" : typ.surplusPoints >= 0 ? "fits_typical" : high.surplusPoints >= 0 ? "needs_best_case" : "exceeds_all_scenarios";

  const carries = usable.filter((u) => u.committedPoints != null && u.committedPoints > 0 && u.carryOverPoints != null).map((u) => (u.carryOverPoints as number) / (u.committedPoints as number));
  const carryOver = carries.length >= MIN_SAMPLE
    ? { lowPoints: r2(demand * Math.min(...carries)), typicalPoints: r2(demand * median(carries)), highPoints: r2(demand * Math.max(...carries)), basis: `Past carry-over as a share of committed points over ${carries.length} sprints, applied to this demand.` }
    : null;

  const riskWindow = outlook === "fits_all_scenarios" ? null : {
    from: typ.reachedBy,
    to: low.reachedBy,
    note: !target.weeklyHours ? "Weekly capacity was not supplied, so no dates are projected." : low.reachedBy === null ? "At the lowest observed rate demand is not reached within the period." : "Demand is reached between the typical and the lowest-rate projection.",
  };

  // Confidence: evidence quality, sample size, stability, freshness, completeness. Each factor is shown; the sum maps to a level. Capacity or history gaps cap it.
  const cv = mean(rates) > 0 ? Math.sqrt(rates.reduce((a, b) => a + (b - mean(rates)) ** 2, 0) / rates.length) / mean(rates) : null;
  const solid = usable.filter((u) => u.evidence === "observed" || u.evidence === "reconstructed").length;
  const factors = [
    { name: "Sample size", points: usable.length >= STRONG_SAMPLE ? 2 : 1, max: 2, note: `${usable.length} comparable sprints (${STRONG_SAMPLE}+ is strong, ${MIN_SAMPLE}-${STRONG_SAMPLE - 1} is thin).` },
    { name: "Stability", points: cv === null ? 0 : cv <= CV_STABLE ? 2 : cv <= CV_MODERATE ? 1 : 0, max: 2, note: cv === null ? "Rates could not be compared." : `Rates vary by ${Math.round(cv * 100)}% around their mean (stable <= ${CV_STABLE * 100}%).` },
    { name: "Data freshness", points: input.dataAgeHours != null && input.dataAgeHours <= FRESH_HOURS ? 1 : 0, max: 1, note: input.dataAgeHours == null ? "Jira data age is unknown." : `Jira data is ${Math.round(input.dataAgeHours)}h old (fresh <= ${FRESH_HOURS}h).` },
    { name: "History quality", points: solid === usable.length ? 1 : 0, max: 1, note: solid === usable.length ? "Every sprint was rebuilt from the full changelog." : `${usable.length - solid} sprint(s) rely on inferred membership.` },
  ];
  const score = factors.reduce((s, f) => s + f.points, 0);
  const level: ConfidenceLevel = score >= CONFIDENCE_CUTOFFS.high ? "high" : score >= CONFIDENCE_CUTOFFS.medium ? "medium" : "low";

  return {
    status: "ok", reasons: [], ...base,
    demand: { points: demand, typicalCommittedPoints: typicalCommitted, trend: demandTrend },
    scenarios, outlook, carryOver, riskWindow,
    confidence: { level, score, maxScore: 6, factors },
  };
}

/** Days from `from` to `to` inclusive of both ends; used for window labels only. */
export const spanDays = (from: Ymd, to: Ymd) => Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
export { addDays };
