import { describe, expect, it } from "vitest";
import { capacityEffort, effortMetrics, effortViewOf, hasKnownHistory, issueObservedHours, mergeRanges, observedUnionHours, periodOf, projectCapacityHours, type EffortRules } from "./capacityEffort";
import { weekdaySegments, skipDaysOf } from "./workingHours";
import { CUTI_BERSAMA, DEFAULT_INDONESIAN_HOLIDAYS } from "./dates";
import { workHoursRows, workSummary, type ProgressView, type ProjectIssue, type ProjectRow } from "./workloadAnalysis";
import { monthsInFilter } from "./workloadAnalysis";

const TZ = "Asia/Jakarta"; // UTC+7
const J = (s: string): number => Date.parse(`${s}:00+07:00`);
const PERIOD = { from: "2026-03-01", to: "2026-03-31" };
const ELAPSED: ProgressView = { mode: "elapsed", skipLunch: false };
const W0817: ProgressView = { mode: "0817", skipLunch: false };

/** An issue with known history whose In Progress stretches are `spans` ("YYYY-MM-DDTHH:MM" Jakarta). */
function issue(key: string, sp: number, spans: Array<[string, string]>, over: Partial<ProjectIssue> = {}): ProjectIssue {
  const ms = spans.map(([a, b]): [number, number] => [J(a), J(b)]);
  return {
    key, summary: key, type: "Story", status: "Done", storyPoints: sp,
    inProgressHours: ms.reduce((n, [a, b]) => n + (b - a) / 3_600_000, 0),
    inProgressQuality: "calculated",
    inProgressSpans: ms,
    inProgressWeekdaySegments: weekdaySegments(ms, TZ),
    createdDate: "2026-03-01",
    ...over,
  };
}
const row = (key: string, issues: ProjectIssue[]): ProjectRow => ({ key, summary: key, issueCount: issues.length, storyPoints: issues.reduce((n, i) => n + i.storyPoints, 0), issues });
const obs = (i: ProjectIssue, v: ProgressView, p = PERIOD) => issueObservedHours(i, v, p, TZ);

describe("mergeRanges", () => {
  it("merges overlapping, touching and nested ranges, in any order, and drops empty or reversed ones", () => {
    expect(mergeRanges([[5, 9], [1, 3], [2, 4], [4, 5], [6, 7], [8, 8], [10, 2]])).toEqual([[1, 9]]);
    expect(mergeRanges([[1, 2], [3, 4]])).toEqual([[1, 2], [3, 4]]);
    expect(mergeRanges([])).toEqual([]);
  });
  it("does not change its input", () => {
    const input: Array<[number, number]> = [[3, 4], [1, 2]];
    mergeRanges(input);
    expect(input).toEqual([[3, 4], [1, 2]]);
  });
});

describe("issueObservedHours: clipped to the period", () => {
  // Tue 2026-03-03 09:00 -> Tue 2026-03-03 17:00
  it("elapsed counts the whole stretch when it is inside the period", () => {
    expect(obs(issue("A", 3, [["2026-03-03T09:00", "2026-03-03T17:00"]]), ELAPSED)).toBe(8);
  });
  it("clips a stretch that starts before the period and one that ends after it (elapsed)", () => {
    expect(obs(issue("A", 3, [["2026-02-28T12:00", "2026-03-01T12:00"]]), ELAPSED)).toBe(12); // only 1 March counts
    expect(obs(issue("A", 3, [["2026-03-31T12:00", "2026-04-01T12:00"]]), ELAPSED)).toBe(12); // only 31 March counts
    expect(obs(issue("A", 3, [["2026-02-10T09:00", "2026-02-11T09:00"]]), ELAPSED)).toBe(0); // wholly outside
  });
  it("clips by local day in a working mode (a night is already split, outside days are dropped)", () => {
    const i = issue("A", 3, [["2026-02-27T16:00", "2026-03-02T10:00"]]); // Fri 27 Feb 16:00 -> Mon 2 Mar 10:00
    expect(obs(i, W0817)).toBe(2); // Mon 2 Mar 08:00-10:00 only; Friday is before the period, the weekend is dropped
  });
  it("an open stretch counts up to where the loader closed it (now), clipped to the period end", () => {
    const open = issue("A", 3, [["2026-03-30T09:00", "2026-04-05T09:00"]]); // still open when the page loaded on 5 April
    expect(obs(open, W0817)).toBe(17); // Mon 30 March 09-17 (8 h) + Tue 31 March 08-17 (9 h)
  });
  it("skips holidays, takes lunch out, and a custom window equals the matching preset", () => {
    const i = issue("A", 3, [["2026-03-03T08:00", "2026-03-04T17:00"]]); // Tue + Wed, 9 h each
    expect(obs(i, { ...W0817, skipDays: new Set(["2026-03-04"]) })).toBe(9);
    expect(obs(i, { ...W0817, skipLunch: true })).toBe(16);
    expect(obs(i, { mode: "custom", skipLunch: false, custom: { startMin: 480, endMin: 1020 } })).toBe(obs(i, W0817));
    expect(obs(i, { mode: "custom", skipLunch: true, custom: { startMin: 480, endMin: 1020 } })).toBe(obs(i, { ...W0817, skipLunch: true }));
  });
  it("has no figure for an invalid custom window", () => {
    expect(obs(issue("A", 3, [["2026-03-03T09:00", "2026-03-03T17:00"]]), { mode: "custom", skipLunch: false, custom: null })).toBeNull();
  });
});

describe("observedUnionHours: overlapping issues count once", () => {
  // A: Tue 09-15, B: Tue 13-17 (overlap 13-15), C: Wed 09-10
  const A = issue("A", 2, [["2026-03-03T09:00", "2026-03-03T15:00"]]);
  const B = issue("B", 2, [["2026-03-03T13:00", "2026-03-03T17:00"]]);
  const C = issue("C", 1, [["2026-03-04T09:00", "2026-03-04T10:00"]]);
  it("differs from the sum exactly by the overlap (elapsed and working)", () => {
    for (const v of [ELAPSED, W0817]) {
      const sum = [A, B, C].reduce((n, i) => n + (obs(i, v) ?? 0), 0);
      expect(sum).toBe(11); // 6 + 4 + 1
      expect(observedUnionHours([A, B, C], v, PERIOD, TZ)).toBe(9); // Tue 09-17 (8 h) + Wed 09-10 (1 h)
    }
  });
  it("equals the sum when nothing overlaps, and is 0 for no issues", () => {
    expect(observedUnionHours([A, C], W0817, PERIOD, TZ)).toBe(7);
    expect(observedUnionHours([], W0817, PERIOD, TZ)).toBe(0);
  });
  it("merges an issue's own back-to-back stretches and identical copies", () => {
    expect(observedUnionHours([A, A], ELAPSED, PERIOD, TZ)).toBe(6);
  });
  it("lunch and holidays are removed from the union too", () => {
    expect(observedUnionHours([A, B], { ...W0817, skipLunch: true }, PERIOD, TZ)).toBe(7);
    expect(observedUnionHours([A, B, C], { ...W0817, skipDays: skipDaysOf(["2026-03-03"], [], false) }, PERIOD, TZ)).toBe(1);
  });
  it("is null for an invalid custom window", () => {
    expect(observedUnionHours([A], { mode: "custom", skipLunch: false, custom: null }, PERIOD, TZ)).toBeNull();
  });
  it("working-hours union can never exceed the working hours of the days it touches", () => {
    const many = Array.from({ length: 12 }, (_, n) => issue(`X${n}`, 1, [["2026-03-03T08:00", "2026-03-03T17:00"]]));
    expect(many.reduce((n, i) => n + (obs(i, W0817) ?? 0), 0)).toBe(108);
    expect(observedUnionHours(many, W0817, PERIOD, TZ)).toBe(9);
  });
});

describe("hasKnownHistory", () => {
  it("trusts calculated, active and verified-zero history; not incomplete or absent", () => {
    expect(hasKnownHistory({ inProgressQuality: "calculated", inProgressHours: 3 })).toBe(true);
    expect(hasKnownHistory({ inProgressQuality: "active", inProgressHours: 3 })).toBe(true);
    expect(hasKnownHistory({ inProgressQuality: "verified_zero", inProgressHours: 0 })).toBe(true);
    expect(hasKnownHistory({ inProgressQuality: "incomplete", inProgressHours: 0 })).toBe(false);
    expect(hasKnownHistory({ inProgressQuality: "incomplete", inProgressHours: 5 })).toBe(false);
    expect(hasKnownHistory({ inProgressQuality: undefined, inProgressHours: 5 })).toBe(false);
  });
});

describe("effortMetrics", () => {
  const HPS = 4;
  const metrics = (rows: ProjectRow[], entries = {}, view: ProgressView = W0817, period: typeof PERIOD | null = PERIOD) => effortMetrics({ rows, entries, hoursPerSp: HPS, view, period, tz: TZ });
  /** A done issue (the app's done-status rule); Jira usually has no resolution date for it, so `resolved` is optional. */
  const done = (key: string, sp: number, spans: Array<[string, string]>, resolved: string | null, over: Partial<ProjectIssue> = {}) => issue(key, sp, spans, { done: true, ...(resolved ? { resolvedDate: resolved } : {}), ...over });
  const a = done("A", 2, [["2026-03-03T09:00", "2026-03-03T17:00"]], "2026-03-03"); // 8 h, completed
  const b = done("B", 3, [["2026-03-04T08:00", "2026-03-04T17:00"]], "2026-03-04"); // 9 h, completed
  const c = done("C", 0, [["2026-03-05T09:00", "2026-03-05T11:00"]], "2026-03-05"); // no points, 2 h
  const d = issue("D", 5, [], { inProgressQuality: "incomplete", inProgressHours: 0 }); // history unknown, unresolved
  const base = [row("Epic", [a, b, c, d])];

  it("separates planned effort, summed and de-duplicated duration, and the observed hours per point of the COMPLETED issues", () => {
    const m = metrics(base);
    expect(m.plannedEffortHours).toBe(40); // (2+3+0+5) x 4
    expect(m.summedHours).toBe(19); // A 8 + B 9 + C 2; D is unknown, not 0
    expect(m.dedupedHours).toBe(19);
    expect(m.observedHoursPerSp).toBe(3.4); // (8+9) h / (2+3) points
    expect(m.estimateVariancePct).toBe(-15); // (17 - 20) / 20, same issues
    expect(m.counts).toEqual({ issues: 4, knownHistory: 3, missingHistory: 1, missingPoints: 1, pointedKnown: 2, comparable: 2, overrideExcluded: 0, notCompleted: 0, truncated: 0 });
  });

  describe("populations: only completed, period-contained issues enter the ratios", () => {
    const open = issue("E", 4, [["2026-03-10T09:00", "2026-03-10T13:00"]]); // 4 h so far, still open: duration not final
    const late = done("F", 2, [["2026-03-30T09:00", "2026-03-30T17:00"]], "2026-04-02"); // resolved after the period
    // A person who resigned on 4 March: this issue was done after that date, so part of its In Progress time falls outside the period.
    const crossing = done("G", 1, [["2026-03-03T09:00", "2026-03-06T17:00"]], null, { createdDate: "2026-03-02" });
    const SHORT = { from: "2026-03-01", to: "2026-03-04" };
    it("an open issue counts in the summed duration but not in hours per point or the variance", () => {
      const m = metrics([row("Epic", [a, b, open])]);
      expect(m.summedHours).toBe(21);
      expect(m.observedHoursPerSp).toBe(3.4); // unchanged by the open issue
      expect(m.estimateVariancePct).toBe(-15);
      expect(m.counts).toMatchObject({ pointedKnown: 3, comparable: 2, notCompleted: 1 });
    });
    it("an issue resolved after the period ended, or created before it began, is not completed in it", () => {
      expect(metrics([row("Epic", [a, late])]).counts).toMatchObject({ comparable: 1, notCompleted: 1 });
      const old = done("H", 2, [["2026-03-03T09:00", "2026-03-03T10:00"]], null, { createdDate: "2026-02-10" });
      expect(metrics([row("Epic", [a, old])]).counts).toMatchObject({ comparable: 1, notCompleted: 1 });
    });
    it("a done issue with no Jira resolution date still counts as completed (most Done issues have none)", () => {
      const noDate = done("N", 2, [["2026-03-03T09:00", "2026-03-03T17:00"]], null);
      expect(noDate.resolvedDate).toBeUndefined();
      expect(metrics([row("Epic", [noDate])]).counts).toMatchObject({ comparable: 1, notCompleted: 0 });
    });
    it("an issue whose In Progress time crosses the period end is truncated and left out, and reported", () => {
      const m = metrics([row("Epic", [a, crossing])], {}, W0817, SHORT);
      expect(m.counts).toMatchObject({ comparable: 1, truncated: 1, notCompleted: 0 });
      expect(m.observedHoursPerSp).toBe(4); // A only: 8 h / 2 points
      expect(issueObservedHours(crossing, ELAPSED, SHORT, TZ)).toBe(39); // only the part inside the period is counted in the summed duration (3 Mar 09:00 to 5 Mar 00:00)
    });
    it("the counts always add up", () => {
      const c1 = metrics([row("Epic", [a, b, open, late, crossing]), row("Typed", [issue("T", 1, [["2026-03-03T09:00", "2026-03-03T10:00"]], { done: true })])], { Typed: { hour: 3, remark: "" } }).counts;
      expect(c1.comparable + c1.overrideExcluded + c1.notCompleted + c1.truncated).toBe(c1.pointedKnown);
    });
    it("nobody completed: no ratio, not zero", () => {
      const m = metrics([row("Epic", [open])]);
      expect(m.observedHoursPerSp).toBeNull();
      expect(m.estimateVariancePct).toBeNull();
    });
    it("an issue with unknown history or without points never enters the ratios", () => {
      expect(metrics([row("E", [d])]).observedHoursPerSp).toBeNull();
      expect(metrics([row("E", [c])]).observedHoursPerSp).toBeNull(); // no points: no division by zero
    });
  });

  describe("planned effort and the period", () => {
    it("is placed inside the period only for done issues created within it; the breakdown adds up to the planned effort", () => {
      const open = issue("E", 4, [["2026-03-10T09:00", "2026-03-10T13:00"]]);
      const m = metrics([row("Epic", [a, b, open])]);
      expect(m.plannedEffortHours).toBe(36); // (2+3+4) x 4
      expect(m.plannedBreakdown).toEqual({ completedInPeriod: { hours: 20, issues: 2 }, notCompleted: { hours: 16, issues: 1 }, override: { hours: 0, epics: 0 } });
      expect(m.plannedPeriodAligned).toBe(false);
      const sum = m.plannedBreakdown.completedInPeriod.hours + m.plannedBreakdown.notCompleted.hours + m.plannedBreakdown.override.hours;
      expect(sum).toBe(m.plannedEffortHours);
    });
    it("is aligned when everything planned is done and was created within the period", () => {
      expect(metrics([row("Epic", [a, b, c])]).plannedPeriodAligned).toBe(true);
    });
    it("an issue created before the period start is not placed in it", () => {
      const before = done("H", 2, [["2026-03-03T09:00", "2026-03-03T10:00"]], null, { createdDate: "2026-02-10" });
      expect(metrics([row("Epic", [a, before])]).plannedPeriodAligned).toBe(false);
    });
    it("is never aligned without a period", () => {
      expect(metrics([row("Epic", [a, b])], {}, W0817, null).plannedPeriodAligned).toBe(false);
    });
  });

  describe("typed overrides", () => {
    it("planned effort uses them; the epic leaves the variance and hours per point, and the breakdown shows the typed hours", () => {
      const m = metrics(base, { Epic: { hour: 100 } });
      expect(m.plannedEffortHours).toBe(100);
      expect(m.overridden).toBe(true);
      expect(m.estimateVariancePct).toBeNull();
      expect(m.observedHoursPerSp).toBeNull();
      expect(m.counts).toMatchObject({ overrideExcluded: 2, comparable: 0 });
      expect(m.plannedBreakdown.override).toEqual({ hours: 100, epics: 1 });
      expect(m.plannedPeriodAligned).toBe(false); // typed hours cannot be placed in the period
    });
    it("a second epic without an override still gets a variance from its own completed issues", () => {
      const e = done("E", 1, [["2026-03-09T09:00", "2026-03-09T13:00"]], "2026-03-09");
      const both = metrics([...base, row("Other", [e])], { Epic: { hour: 100 } });
      expect(both.plannedEffortHours).toBe(104);
      expect(both.estimateVariancePct).toBe(0); // E: 4 h observed vs 1 x 4
      expect(both.counts.comparable).toBe(1);
      expect(both.plannedBreakdown).toMatchObject({ completedInPeriod: { hours: 4, issues: 1 }, override: { hours: 100, epics: 1 } });
    });
  });

  it("counts an issue that appears twice once", () => {
    const m = metrics([row("Epic", [a, b]), row("Again", [a])]);
    expect(m.counts.issues).toBe(2);
    expect(m.summedHours).toBe(17);
  });
  it("has no figures without a period or for an invalid window, and never divides by zero", () => {
    expect(metrics(base, {}, W0817, null)).toMatchObject({ summedHours: null, dedupedHours: null, observedHoursPerSp: null, estimateVariancePct: null });
    expect(metrics(base, {}, { mode: "custom", skipLunch: false, custom: null })).toMatchObject({ summedHours: null, dedupedHours: null });
    expect(metrics([])).toMatchObject({ plannedEffortHours: 0, summedHours: 0, dedupedHours: 0, observedHoursPerSp: null, estimateVariancePct: null });
  });
  it("a custom window gives the same figures as the matching preset", () => {
    const custom: ProgressView = { mode: "custom", skipLunch: false, custom: { startMin: 480, endMin: 1020 } };
    expect(metrics(base, {}, custom)).toEqual(metrics(base, {}, W0817));
  });
  it("summed duration can exceed the working hours of the period while the de-duplicated one cannot", () => {
    const stacked = row("Stack", Array.from({ length: 10 }, (_, n) => issue(`S${n}`, 1, [["2026-03-03T08:00", "2026-03-03T17:00"]])));
    const m = metrics([stacked]);
    expect(m.summedHours).toBe(90);
    expect(m.dedupedHours).toBe(9);
  });
});

describe("effortViewOf: leave days follow capacity's rule", () => {
  const i = issue("A", 2, [["2026-03-03T08:00", "2026-03-04T17:00"]]); // Tue + Wed, 9 h each
  it("leaves recorded leave days out of working-mode observed duration, without touching the page's own view", () => {
    const own: ProgressView = { ...W0817, skipDays: new Set(["2026-03-10"]) };
    const v = effortViewOf(own, ["2026-03-04"]);
    expect(issueObservedHours(i, v, PERIOD, TZ)).toBe(9);
    expect(issueObservedHours(i, own, PERIOD, TZ)).toBe(18); // legacy view unchanged
    expect([...(own.skipDays ?? [])]).toEqual(["2026-03-10"]);
    expect([...(v.skipDays ?? [])].sort()).toEqual(["2026-03-04", "2026-03-10"]);
  });
  it("works when the page skips no holidays, and keeps elapsed untouched (24/7, never compared with capacity)", () => {
    expect(issueObservedHours(i, effortViewOf(W0817, ["2026-03-03", "2026-03-04"]), PERIOD, TZ)).toBe(0);
    expect(effortViewOf(ELAPSED, ["2026-03-03"])).toBe(ELAPSED);
  });
});

describe("capacityEffort: planning comparisons and observed coverage are separate metrics", () => {
  const a = issue("A", 5, [["2026-03-03T08:00", "2026-03-03T17:00"]], { done: true, resolvedDate: "2026-03-03" }); // 9 h, completed
  const open = issue("O", 5, [["2026-03-04T08:00", "2026-03-04T10:00"]]); // open
  const ALIGNED: EffortRules = { skipHolidays: true, skipCutiBersama: false };
  const run = (over: Partial<Parameters<typeof capacityEffort>[0]> = {}) => capacityEffort({ rows: [row("E", [a])], entries: {}, hoursPerSp: 4, view: W0817, period: PERIOD, tz: TZ, capacityHours: 100, rules: ALIGNED, ...over });

  it("with everything done in the period, planned demand and completed planned effort are equal, and no caveat is raised", () => {
    const m = run();
    expect(m).toMatchObject({ plannedEffortHours: 20, plannedPeriodAligned: true, plannedDemandPct: 20, completedPlannedPct: 20, dedupedHours: 9, observedCoveragePct: 9, capacityHours: 100 });
    expect(m.warnings).toEqual([]);
  });

  describe("planned demand ÷ capacity includes everything planned", () => {
    it("counts issues that are not done, with a caveat; completed planned effort counts only the done, period-eligible ones", () => {
      const m = run({ rows: [row("E", [a, open])] });
      expect(m.plannedEffortHours).toBe(40); // (5 + 5) x 4
      expect(m.plannedDemandPct).toBe(40); // 40 / 100, open issue included
      expect(m.completedPlannedPct).toBe(20); // 20 / 100, only A
      expect(m.plannedBreakdown.notCompleted.hours).toBe(20);
      expect(m.warnings).toContain("plannedNotPeriodAligned");
      expect(m.completedPlannedPct!).toBeLessThanOrEqual(m.plannedDemandPct!);
    });
    it("is the form's planned effort over capacity, not the observed duration: the three percentages differ", () => {
      const m = run({ rows: [row("E", [a, open])] });
      expect(m.observedCoveragePct).toBe(11); // (9 + 2) h de-duplicated / 100
      expect(new Set([m.plannedDemandPct, m.completedPlannedPct, m.observedCoveragePct]).size).toBe(3);
    });
    it("reproduces the report's person-702 shape: 942 h planned, 927 h completed, 1,020 h capacity", () => {
      const done927 = issue("D", 927, [["2026-03-03T08:00", "2026-03-03T17:00"]], { done: true });
      const open15 = issue("O", 15, [["2026-03-04T08:00", "2026-03-04T10:00"]]);
      const m = capacityEffort({ rows: [row("E", [done927, open15])], entries: {}, hoursPerSp: 1, view: W0817, period: PERIOD, tz: TZ, capacityHours: 1020, rules: ALIGNED });
      expect(m.plannedEffortHours).toBe(942);
      expect(m.plannedBreakdown.completedInPeriod.hours).toBe(927);
      expect(m.plannedDemandPct).toBe(92.4);
      expect(m.completedPlannedPct).toBe(90.9);
    });
    it("includes typed epic overrides in planned demand and leaves them out of completed planned effort", () => {
      const f = issue("F", 10, [["2026-03-05T09:00", "2026-03-05T11:00"]], { done: true });
      const m = run({ rows: [row("E", [a]), row("Other", [f])], hoursPerSp: 1, entries: { E: { hour: 30, remark: "" } } });
      expect(m.plannedEffortHours).toBe(40); // 30 typed + 10 x 1
      expect(m.plannedDemandPct).toBe(40);
      expect(m.completedPlannedPct).toBe(10); // F only: the typed epic cannot be classified
      expect(m.plannedBreakdown.override).toEqual({ hours: 30, epics: 1 });
      expect(m.warnings).toContain("plannedNotPeriodAligned");
      expect(m.counts.overrideExcluded).toBe(1);
    });
    it("a person with only a typed epic: demand uses the typed hours, completed planned effort is 0, not n/a", () => {
      const m = run({ entries: { E: { hour: 50, remark: "" } } });
      expect(m).toMatchObject({ plannedDemandPct: 50, completedPlannedPct: 0 });
    });
    it("warns above 100% as a planning signal (demand), independently of the completed share", () => {
      const m = run({ rows: [row("E", [a, open])], capacityHours: 30 });
      expect(m.plannedDemandPct).toBe(133.3);
      expect(m.warnings).toContain("plannedDemandOver100");
    });
    it("does not change with the selected mode, holidays or cuti bersama (they affect observed duration only)", () => {
      const base = run({ rows: [row("E", [a, open])] });
      for (const over of [{ view: ELAPSED }, { rules: { skipHolidays: false, skipCutiBersama: false } }, { rules: { skipHolidays: true, skipCutiBersama: true } }, { view: { mode: "custom", skipLunch: false, custom: null } as ProgressView }]) {
        const m = run({ rows: [row("E", [a, open])], ...over });
        expect([m.plannedDemandPct, m.completedPlannedPct]).toEqual([base.plannedDemandPct, base.completedPlannedPct]);
      }
    });
  });

  describe("reporting-period caveats", () => {
    const SCOPE = { from: "2026-01-01", to: "2026-03-31" };
    it("raises no period caveat when the capacity period is the whole scope", () => {
      expect(run({ period: SCOPE, scope: SCOPE }).warnings).not.toContain("periodNarrowerThanScope");
    });
    it("warns when the person joined after the scope started or left before it ended (planned demand then covers more days than capacity)", () => {
      expect(run({ scope: { from: "2026-01-01", to: "2026-03-31" } }).warnings).toContain("periodNarrowerThanScope"); // PERIOD starts 1 March
      expect(run({ period: { from: "2026-01-01", to: "2026-03-15" }, scope: SCOPE }).warnings).toContain("periodNarrowerThanScope");
    });
    it("an issue created before the capacity period counts in planned demand but not in completed planned effort", () => {
      const old = issue("OLD", 5, [["2026-03-03T09:00", "2026-03-03T10:00"]], { done: true, createdDate: "2026-02-10" });
      const m = run({ rows: [row("E", [a, old])], scope: { from: "2026-01-01", to: "2026-03-31" } });
      expect(m.plannedDemandPct).toBe(40);
      expect(m.completedPlannedPct).toBe(20);
      expect(m.warnings).toEqual(expect.arrayContaining(["plannedNotPeriodAligned", "periodNarrowerThanScope"]));
    });
    it("an issue Jira says was resolved after the period ended is not completed in it", () => {
      const late = issue("LATE", 5, [["2026-03-30T09:00", "2026-03-30T10:00"]], { done: true, resolvedDate: "2026-04-02" });
      expect(run({ rows: [row("E", [a, late])] }).completedPlannedPct).toBe(20);
    });
    it("a done issue with no Jira resolution date is still completed (most Done issues have none)", () => {
      expect(run().completedPlannedPct).toBe(20);
      const noDate = issue("N", 5, [["2026-03-03T09:00", "2026-03-03T10:00"]], { done: true });
      expect(run({ rows: [row("E", [noDate])] }).completedPlannedPct).toBe(20);
    });
    it("with no period there is nothing to compare", () => {
      const m = run({ period: null });
      expect(m).toMatchObject({ plannedDemandPct: null, completedPlannedPct: null, observedCoveragePct: null });
      expect(m.warnings).toContain("noPeriod");
    });
  });

  describe("coverage needs observed to follow capacity's rules", () => {
    it("elapsed: no percentage, the duration is still shown", () => {
      const m = run({ view: ELAPSED });
      expect(m).toMatchObject({ basis: "elapsed", observedCoveragePct: null, dedupedHours: 9 });
      expect(m.warnings).toContain("coverageElapsed");
    });
    it("holidays counted in observed but excluded from capacity: suppressed", () => {
      const m = run({ rules: { skipHolidays: false, skipCutiBersama: false } });
      expect(m.observedCoveragePct).toBeNull();
      expect(m.warnings).toContain("coverageHolidaysCounted");
    });
    it("cuti bersama skipped in observed but working in capacity: suppressed", () => {
      const m = run({ rules: { skipHolidays: true, skipCutiBersama: true } });
      expect(m.observedCoveragePct).toBeNull();
      expect(m.warnings).toContain("coverageCutiSkipped");
    });
    it("an invalid custom window: nothing to compare", () => {
      const m = run({ view: { mode: "custom", skipLunch: false, custom: null } });
      expect(m.observedCoveragePct).toBeNull();
      expect(m.warnings).toContain("invalidWindow");
    });
    it("a custom window equal to the preset gives the same percentages", () => {
      const custom: ProgressView = { mode: "custom", skipLunch: false, custom: { startMin: 480, endMin: 1020 } };
      expect(run({ view: custom })).toEqual(run());
    });
    it("warns about observed above capacity only when the comparison is valid, and never as overtime", () => {
      expect(run({ capacityHours: 8 }).warnings).toContain("observedOverCapacity");
      expect(run({ capacityHours: 8, rules: { skipHolidays: false, skipCutiBersama: false } }).warnings).not.toContain("observedOverCapacity");
      expect(run({ capacityHours: 8, view: ELAPSED }).warnings).not.toContain("observedOverCapacity");
    });
  });

  it("warns about incomplete history and counts it", () => {
    const d = issue("D", 1, [], { inProgressQuality: "incomplete", inProgressHours: 0 });
    const m = run({ rows: [row("E", [a, d])] });
    expect(m.warnings).toContain("incompleteHistory");
    expect(m.counts.missingHistory).toBe(1);
  });
  it("zero capacity gives no percentages and a warning, not an error (with and without incomplete issues or overrides)", () => {
    for (const over of [{}, { rows: [row("E", [a, open])] }, { entries: { E: { hour: 30, remark: "" } } }]) {
      const z = run({ capacityHours: 0, ...over });
      expect(z).toMatchObject({ plannedDemandPct: null, completedPlannedPct: null, observedCoveragePct: null });
      expect(z.warnings).toContain("noCapacity");
    }
    const m = run({ capacityHours: 0 });
    expect(m).toMatchObject({ plannedDemandPct: null, completedPlannedPct: null, observedCoveragePct: null });
    expect(m.warnings).toContain("noCapacity");
  });
  it("reports a missing period", () => {
    const m = run({ period: null });
    expect(m.warnings).toContain("noPeriod");
    expect(m.plannedDemandPct).toBeNull();
  });
});

describe("capacity and period from the work summary", () => {
  it("capacity is the real working days x (8 h - 3 h meetings); the period is the days that passed", () => {
    expect(projectCapacityHours({ realWorkingDays: 201 })).toBe(1005);
    expect(projectCapacityHours({ realWorkingDays: 0 })).toBe(0);
    expect(periodOf({ from: "2026-01-01", to: "2026-11-19" })).toEqual({ from: "2026-01-01", to: "2026-11-19" });
    expect(periodOf({ from: null, to: null })).toBeNull();
  });
});

describe("the existing checklist is unchanged (pinned)", () => {
  // The inputs of the form for a person who joined 2025-12-01, with 15 weekday leave days, on 2026-11-19; public holidays as the route sends them (red days only).
  const holidays = DEFAULT_INDONESIAN_HOLIDAYS.filter((d) => !CUTI_BERSAMA.has(d));
  const leaveDates = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-02-02", "2026-02-03", "2026-02-04", "2026-02-05", "2026-02-06", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
  const summary = { ...workSummary({ year: 2026, today: "2026-11-19", firstJoin: "2025-12-01", holidays, leaveDates }), hoursTaken: 942 };
  const months = monthsInFilter(2026, new Date("2026-11-19T12:00:00Z"), "running", { firstJoin: "2025-12-01" });

  it("work summary: days and hours of the plan and of what happened", () => {
    expect(summary).toMatchObject({
      expectedWeekdays: 261, expectedWeekdayHours: 2088, expectedHolidayDays: 13, expectedHolidayHours: 104, expectedLeaveDays: 16, expectedLeaveHours: 128,
      expectedWorkingDays: 232, availableHours: 1160, meetingHours: 696,
      from: "2026-01-01", to: "2026-11-19", weekdays: 231, weekdayHours: 1848, holidayDays: 12, leaveDays: 15, leaveHours: 120, realWorkingDays: 204, meetingsTakenHours: 612,
    });
  });
  it("checklist rows: Expected and Taken of every line, as before", () => {
    expect(months).toBe(11);
    const r = workHoursRows(summary, months, "included");
    expect([r.manHours.expected, r.manHours.taken]).toEqual([174, 161.6]);
    expect(r.manChildren.map((x) => [x.label, x.expectedDays, x.takenDays, x.expected, x.taken])).toEqual([
      ["Available for project works", 232, null, 1160, 942],
      ["Work Hours Total", 261, 231, 2088, 1848],
      ["Meetings (working days)", 232, 204, 696, 612],
      ["Public holiday", 13, 13, 104, 104],
      ["On leave (including sick, other)", 16, 15, 128, 120],
    ]);
    expect([r.workHours.expected, r.workHours.taken]).toEqual([174, 168]);
  });
  it("the new capacity is the existing 8 - 3 rule over the real working days (not the form's Taken, which is the planned effort)", () => {
    expect(projectCapacityHours(summary)).toBe(204 * 5);
    expect(summary.hoursTaken).toBe(942);
  });
});
