import { describe, expect, it } from "vitest";
import { capacityEffort, effortViewOf, projectCapacityHours, periodOf } from "./capacityEffort";
import { weekdaySegments } from "./workingHours";
import { workSummary, type ProgressView, type ProjectIssue } from "./workloadAnalysis";
import { OVER_CAPACITY_PCT, bandOf, buildTrend, comparabilityBlocker, insightsOf, memberMonths, monthBounds, summarize, teamMonths, trendOf, type CellArgs, type MonthCell, type TrendMember } from "./workloadTrend";

const TZ = "Asia/Jakarta";
const J = (s: string): number => Date.parse(`${s}:00+07:00`);
const W0817: ProgressView = { mode: "0817", skipLunch: false };
const RULES = { skipHolidays: true, skipCutiBersama: false };
const TODAY = "2026-06-15"; // a Monday; January to May are complete months, June is the month to date

function issue(key: string, spans: Array<[string, string]>, over: Partial<ProjectIssue & { assigneeId: number }> = {}): ProjectIssue & { assigneeId?: number } {
  const ms = spans.map(([a, b]): [number, number] => [J(a), J(b)]);
  return {
    key, summary: key, type: "Story", status: "Done", storyPoints: 3,
    inProgressHours: ms.reduce((n, [a, b]) => n + (b - a) / 3_600_000, 0),
    inProgressQuality: "calculated",
    inProgressSpans: ms,
    inProgressWeekdaySegments: weekdaySegments(ms, TZ),
    createdDate: "2026-01-05",
    ...over,
  };
}
const ann: TrendMember = { id: 1, name: "Ann", squad: "Alpha", tribe: "T", firstJoin: "", resignDate: "", leaveDates: [] };
const bob: TrendMember = { id: 2, name: "Bob", squad: "Beta", tribe: "T", firstJoin: "", resignDate: "", leaveDates: [] };

function cells(over: Partial<CellArgs> & { issues?: ProjectIssue[] } = {}): MonthCell[] {
  const issues = over.issues ?? [];
  return memberMonths({ member: ann, issues, scopeIssueCount: Math.max(1, issues.length), view: W0817, rules: RULES, year: 2026, today: TODAY, holidays: [], ...over });
}
const march = (c: MonthCell[]) => c[2];

describe("monthBounds", () => {
  it("gives the first and last day of each month, leap February included", () => {
    expect(monthBounds(2026, 1)).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(monthBounds(2026, 2).to).toBe("2026-02-28");
    expect(monthBounds(2028, 2).to).toBe("2028-02-29");
    expect(monthBounds(2026, 12)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("monthly aggregation", () => {
  it("is observed In Progress hours / (working days x 5 h) for the month", () => {
    const c = march(cells({ issues: [issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]])] }));
    expect(c.status).toBe("ok");
    expect(c.capacityHours).toBe(110); // 22 weekdays in March 2026 x 5 h
    expect(c.workloadHours).toBe(8);
    expect(c.pct).toBe(7.3);
    expect(c.issues).toBe(1);
  });

  it("de-duplicates overlapping issues: a moment counts once", () => {
    const a = issue("A", [["2026-03-03T09:00", "2026-03-03T13:00"]]);
    const b = issue("B", [["2026-03-03T11:00", "2026-03-03T15:00"]]);
    expect(march(cells({ issues: [a, b] })).workloadHours).toBe(6); // 09-15, not 4 + 4
  });

  it("does not put an issue's whole duration in its creation month: a stretch over a month end is split by day", () => {
    const i = issue("A", [["2026-03-30T09:00", "2026-04-02T17:00"]], { createdDate: "2026-03-30" });
    const c = cells({ issues: [i] });
    expect(c[2].workloadHours).toBe(17); // Mon 30 (09-17 = 8) + Tue 31 (08-17 = 9)
    expect(c[3].workloadHours).toBe(18); // Wed 1 (08-17 = 9) + Thu 2 (08-17 = 9)
    expect(c[2].workloadHours! + c[3].workloadHours!).toBe(35); // each hour once
    expect(c[0].workloadHours).toBe(0); // January: real zero, the engineer has issues with known history
  });

  it("a stretch spanning several months is attributed to each month it covers (no double counting)", () => {
    const i = issue("A", [["2026-01-26T08:00", "2026-03-06T17:00"]]);
    const c = cells({ issues: [i] });
    // Jan 26-30 (5 d), Feb (20 d), Mar 2-6 (5 d): 9 h each day in the 08-17 window
    expect(c.slice(0, 3).map((x) => x.workloadHours)).toEqual([45, 180, 45]);
  });

  it("year boundaries: a December stretch into January only counts the selected year's part", () => {
    const i = issue("A", [["2025-12-30T08:00", "2026-01-02T17:00"]], { createdDate: "2025-12-30" });
    const c = cells({ issues: [i] });
    expect(c[0].workloadHours).toBe(18); // Thu 1 + Fri 2 January (a 2026 holiday is not in the list here)
    const dec = memberMonths({ member: ann, issues: [issue("B", [["2026-12-30T08:00", "2027-01-04T17:00"]])], scopeIssueCount: 1, view: W0817, rules: RULES, year: 2026, today: "2027-02-01", holidays: [] });
    expect(dec[11].workloadHours).toBe(18); // Wed 30 + Thu 31 December; 2027 is not counted in 2026
    expect(dec[11].status).toBe("ok");
  });

  it("is never capped at 100%", () => {
    // Every weekday of March, 08:00-17:00: 22 x 9 = 198 h against 110 h of capacity
    const days = Array.from({ length: 31 }, (_, d) => `2026-03-${String(d + 1).padStart(2, "0")}`).filter((d) => ![1, 7, 8, 14, 15, 21, 22, 28, 29].includes(Number(d.slice(8))));
    const i = issue("A", days.map((d): [string, string] => [`${d}T08:00`, `${d}T17:00`]));
    const c = march(cells({ issues: [i] }));
    expect(c.pct).toBe(180);
    expect(c.pct).toBeGreaterThan(OVER_CAPACITY_PCT);
  });
});

describe("partial months, future months and employment", () => {
  it("the current month is month-to-date and the later months are future (not plotted as observations)", () => {
    const c = cells({ issues: [issue("A", [["2026-06-08T09:00", "2026-06-09T17:00"]])] });
    expect(c[5].status).toBe("partial_month");
    expect(c[5].capacityHours).toBe(55); // 1-15 June: 11 weekdays x 5 h (to today)
    expect(c[5].pct).not.toBeNull();
    for (const m of c.slice(6)) expect(m).toMatchObject({ status: "future", pct: null, workloadHours: null, capacityHours: 0 });
  });

  it("a month that has not ended is excluded from summaries, a complete one is not", () => {
    const s = summarize(ann, cells({ issues: [issue("A", [["2026-06-08T09:00", "2026-06-09T17:00"]])] }));
    expect(s.countedMonths).toBe(5); // January to May
    expect(s.eligibleMonths).toBe(5);
  });

  it("an engineer who joined mid-month has the pro-rata capacity of that month and none before", () => {
    const c = cells({ member: { ...ann, firstJoin: "2026-03-16" }, issues: [issue("A", [["2026-03-17T09:00", "2026-03-17T17:00"]])] });
    expect(c[0].status).toBe("not_employed");
    expect(c[1].status).toBe("not_employed");
    expect(march(c).capacityHours).toBe(60); // 16-31 March: 12 weekdays x 5 h
    expect(march(c).pct).toBe(13.3);
    expect(c[3].status).toBe("ok");
    expect(c[3].workloadHours).toBe(0);
  });

  it("an engineer who left has capacity up to the Resign Date and none after", () => {
    const c = cells({ member: { ...ann, resignDate: "2026-03-13" }, issues: [issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]])] });
    expect(march(c).capacityHours).toBe(50); // 2-6 and 9-13 March: 10 weekdays x 5 h
    expect(march(c).pct).toBe(16);
    expect(c[3].status).toBe("not_employed");
  });
});

describe("leave, holidays and zero capacity", () => {
  it("public holidays and recorded leave come off the capacity, and observed time on a leave day is left out", () => {
    const i = issue("A", [["2026-03-03T08:00", "2026-03-05T17:00"]]); // Tue, Wed, Thu 9 h each
    const plain = march(cells({ issues: [i] }));
    expect(plain.capacityHours).toBe(110);
    expect(plain.workloadHours).toBe(27);
    const withLeave = march(cells({ member: { ...ann, leaveDates: ["2026-03-04"] }, issues: [i] }));
    expect(withLeave.capacityHours).toBe(105);
    expect(withLeave.workloadHours).toBe(18);
    const withHoliday = march(cells({ holidays: ["2026-03-19"], issues: [i] }));
    expect(withHoliday.capacityHours).toBe(105);
    expect(withHoliday.workloadHours).toBe(27);
  });

  it("holiday + leave on the same day come off once", () => {
    expect(march(cells({ member: { ...ann, leaveDates: ["2026-03-19"] }, holidays: ["2026-03-19"] })).capacityHours).toBe(105);
  });

  it("a month with no working days left has no denominator: N/A, not 0%", () => {
    const weekdays = Array.from({ length: 31 }, (_, d) => `2026-03-${String(d + 1).padStart(2, "0")}`).filter((d) => ![1, 7, 8, 14, 15, 21, 22, 28, 29].includes(Number(d.slice(8))));
    const c = march(cells({ member: { ...ann, leaveDates: weekdays }, issues: [issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]])] }));
    expect(c).toMatchObject({ status: "no_capacity", pct: null, workloadHours: null, capacityHours: 0 });
  });

  it("zero-capacity months are left out of the average, not counted as 0%", () => {
    const c = cells({ member: { ...ann, leaveDates: [] }, issues: [issue("A", [["2026-03-03T08:00", "2026-03-03T17:00"]])] });
    c[0] = { ...c[0], status: "no_capacity", pct: null, workloadHours: null, capacityHours: 0 };
    const s = summarize(ann, c);
    expect(s.countedMonths).toBe(4); // Jan is N/A; Feb-May count
    expect(s.avgPct).toBe(2.1); // (0 + 8.2 + 0 + 0) / 4; treating January as 0% would give 1.6
  });
});

describe("zero versus missing data", () => {
  it("no issues in scope at all is N/A (nothing recorded), not a measured 0%", () => {
    const c = cells({ issues: [], scopeIssueCount: 0 });
    expect(march(c)).toMatchObject({ status: "no_scope_issues", pct: null, workloadHours: null });
  });

  it("issues with complete history but no In Progress time in the month is a real 0%", () => {
    const c = cells({ issues: [issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]])] });
    expect(c[3]).toMatchObject({ status: "ok", pct: 0, workloadHours: 0 });
  });

  it("issues whose status history is incomplete give N/A (unknown), even when they have a lower-bound figure", () => {
    const unknown = issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]], { inProgressQuality: "incomplete" });
    const c = cells({ issues: [unknown] });
    expect(march(c)).toMatchObject({ status: "history_incomplete", pct: null, unknownHistory: 1 });
    const noHours = issue("B", [], { inProgressQuality: "incomplete", inProgressHours: 0 });
    expect(march(cells({ issues: [noHours] })).status).toBe("history_incomplete");
  });

  it("stale status history (PR #244) is incomplete history, so it never becomes observed workload", () => {
    // historyIsStale() marks such an issue `incomplete`: its (inflated) figure must not enter the numerator
    const stale = issue("S", [["2026-02-02T08:00", "2026-03-31T17:00"]], { inProgressQuality: "incomplete" });
    const good = issue("G", [["2026-03-03T08:00", "2026-03-03T17:00"]]);
    const c = march(cells({ issues: [stale, good] }));
    expect(c.workloadHours).toBe(9);
    expect(c.unknownHistory).toBe(1);
    expect(c.issues).toBe(1);
  });

  it("verified-zero and active issues count; a missing quality flag does not", () => {
    const active = issue("A", [["2026-03-03T08:00", "2026-03-03T17:00"]], { inProgressQuality: "active" });
    expect(march(cells({ issues: [active] })).workloadHours).toBe(9);
    const noQuality = issue("B", [["2026-03-03T08:00", "2026-03-03T17:00"]], { inProgressQuality: undefined });
    expect(march(cells({ issues: [noQuality] })).status).toBe("history_incomplete");
  });
});

describe("comparability with capacity", () => {
  const i = issue("A", [["2026-03-03T09:00", "2026-03-03T17:00"]]);
  it.each([
    ["elapsed", { mode: "elapsed", skipLunch: false } as ProgressView, RULES],
    ["public holidays counted", W0817, { skipHolidays: false, skipCutiBersama: false }],
    ["cuti bersama skipped", W0817, { skipHolidays: true, skipCutiBersama: true }],
    ["invalid custom window", { mode: "custom", skipLunch: false, custom: null } as ProgressView, RULES],
  ])("%s: no percentage, with a reason", (_n, view, rules) => {
    expect(comparabilityBlocker(view, rules)).toEqual(expect.any(String));
    const c = march(cells({ view, rules, issues: [i] }));
    expect(c).toMatchObject({ status: "not_comparable", pct: null, workloadHours: null });
    expect(c.capacityHours).toBe(110);
  });
  it("a working mode with holidays skipped and cuti counted is comparable", () => {
    expect(comparabilityBlocker(W0817, RULES)).toBeNull();
  });

  it("agrees with the person form's observed coverage for the same month (one formula, not two)", () => {
    const issues = [issue("A", [["2026-03-03T09:00", "2026-03-04T15:00"]]), issue("B", [["2026-03-04T10:00", "2026-03-06T12:00"]])];
    const leave = ["2026-03-05"];
    const member = { ...ann, leaveDates: leave };
    const c = march(cells({ member, issues }));
    const s = workSummary({ year: 2026, today: TODAY, firstJoin: "2026-03-01", resignDate: "2026-03-31", leaveDates: leave });
    const form = capacityEffort({
      rows: [{ key: "E", summary: "E", issueCount: 2, storyPoints: 6, issues }],
      entries: {}, hoursPerSp: 1, view: effortViewOf(W0817, leave), period: periodOf(s), capacityHours: projectCapacityHours(s), rules: RULES,
    });
    expect(form.observedCoveragePct).not.toBeNull();
    expect(c.pct).toBe(form.observedCoveragePct);
    expect(c.capacityHours).toBe(form.capacityHours);
    expect(c.workloadHours).toBe(form.dedupedHours);
  });
});

describe("trendOf", () => {
  const line = (f: (m: number) => number, months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) => months.map((month) => ({ month, pct: f(month) }));
  it("names a rising and a falling line", () => {
    expect(trendOf(line((m) => 30 + m * 5)).direction).toBe("increasing");
    expect(trendOf(line((m) => 100 - m * 5)).direction).toBe("decreasing");
  });
  it("calls insignificant movement stable", () => {
    expect(trendOf(line((m) => 60 + (m % 2 ? 3 : -3))).direction).toBe("stable");
    expect(trendOf(line(() => 75)).direction).toBe("stable");
    expect(trendOf(line((m) => 60 + m * 0.5)).direction).toBe("stable"); // 0.5 pp a month is under the 2 pp rule
  });
  it("one spike is not a trend", () => {
    expect(trendOf(line((m) => (m === 12 ? 160 : 50))).slopePp).toBeGreaterThan(2);
    expect(trendOf(line((m) => (m === 12 ? 160 : 50))).direction).toBe("stable"); // the slope alone passes 2 pp, R^2 does not
  });
  it("needs at least four valid months", () => {
    expect(trendOf(line((m) => m * 10, [1, 2, 3]))).toEqual({ direction: "insufficient", slopePp: null, r2: null });
    expect(trendOf(line((m) => m * 10, [1, 3, 6, 9]) ).direction).toBe("increasing");
  });
  it("is deterministic", () => {
    const pts = line((m) => 40 + m * 3 + (m % 3));
    expect(trendOf(pts)).toEqual(trendOf([...pts]));
  });
});

describe("summaries", () => {
  const mk = (pcts: Array<number | null>, over: Partial<MonthCell> = {}): MonthCell[] =>
    Array.from({ length: 12 }, (_, i) => {
      const p = pcts[i];
      const status = i >= pcts.length ? "future" : p === null ? "history_incomplete" : "ok";
      return { month: i + 1, from: "", to: "", status, capacityHours: p === null ? 100 : 100, workloadHours: p, pct: p, issues: p === null ? 0 : 1, unknownHistory: 0, ...over } as MonthCell;
    });

  it("average, peak, lowest, over-capacity and available months come from the counted months only", () => {
    const s = summarize(ann, mk([50, 112, null, 90, 100, 30]));
    expect(s.avgPct).toBe(76.4); // (50 + 112 + 90 + 100 + 30) / 5, the N/A month is not a 0
    expect(s.peak).toEqual({ month: 2, pct: 112 });
    expect(s.lowest).toEqual({ month: 6, pct: 30 });
    expect(s.overMonths).toBe(1);
    expect(s.availableMonths).toBe(4); // exactly 100% is within capacity
    expect(s.countedMonths).toBe(5);
    expect(s.eligibleMonths).toBe(6);
    expect(s.coveragePct).toBe(83.3);
    expect(s.maxIncrease).toEqual({ fromMonth: 1, toMonth: 2, pp: 62 });
  });
  it("an engineer with no counted month has nothing, not zeros", () => {
    const s = summarize(ann, mk([null, null]));
    expect(s).toMatchObject({ avgPct: null, peak: null, lowest: null, overMonths: 0, countedMonths: 0, coveragePct: 0 });
    expect(s.trend.direction).toBe("insufficient");
  });
  it("a month-to-date month is not counted", () => {
    const c = mk([50, 60]);
    c[2] = { ...c[2], status: "partial_month", pct: 300, workloadHours: 300 };
    const s = summarize(ann, c);
    expect(s.peak?.pct).toBe(60);
    expect(s.eligibleMonths).toBe(2);
  });
  it("the largest increase only compares consecutive months", () => {
    const s = summarize(ann, mk([10, null, 90, 95]));
    expect(s.maxIncrease).toEqual({ fromMonth: 3, toMonth: 4, pp: 5 });
  });
  it("the team line is capacity-weighted, not a mean of percentages", () => {
    const a = mk([100]).map((c) => ({ ...c, capacityHours: 100, workloadHours: 100, pct: 100 }));
    const b = mk([0]).map((c) => ({ ...c, capacityHours: 300, workloadHours: 0, pct: 0 }));
    expect(teamMonths([a, b])[0]).toMatchObject({ pct: 25, capacityHours: 400, workloadHours: 100, status: "ok" });
    expect(teamMonths([a, b])[5].status).toBe("future");
  });
  it("bands follow the shared thresholds", () => {
    expect(bandOf(120)).toBe("above");
    expect(bandOf(100)).toBe("within");
    expect(bandOf(50)).toBe("within");
    expect(bandOf(49.9)).toBe("available");
  });
});

describe("filters (the numerator narrows, the denominator never does)", () => {
  const rows = [
    { key: "EPIC-A", issues: [issue("A-1", [["2026-03-03T08:00", "2026-03-03T17:00"]], { assigneeId: 1 }), issue("A-2", [["2026-03-04T08:00", "2026-03-04T17:00"]], { assigneeId: 2 })] },
    { key: "EPIC-B", issues: [issue("B-1", [["2026-03-05T08:00", "2026-03-05T17:00"]], { assigneeId: 1 })] },
  ];
  const base = { rows, view: W0817, rules: RULES, year: 2026, today: TODAY, holidays: [] as string[] };
  const marchOf = (t: ReturnType<typeof buildTrend>, id: number) => t.engineers.find((e) => e.member.id === id)!.cells[2];

  it("all engineers: one line each, from their own issues", () => {
    const t = buildTrend({ ...base, members: [ann, bob] });
    expect(t.engineers.map((e) => e.member.name)).toEqual(["Ann", "Bob"]);
    expect(marchOf(t, 1).workloadHours).toBe(18);
    expect(marchOf(t, 2).workloadHours).toBe(9);
  });
  it("engineer filter: only the chosen engineers have lines; the team line is theirs alone", () => {
    const t = buildTrend({ ...base, members: [bob] });
    expect(t.engineers).toHaveLength(1);
    expect(t.team[2].workloadHours).toBe(9);
    expect(t.team[2].capacityHours).toBe(110);
  });
  it("squad filter: the members the page leaves are the ones analysed", () => {
    const squadAlpha = [ann, bob].filter((m) => m.squad === "Alpha");
    const t = buildTrend({ ...base, members: squadAlpha });
    expect(t.engineers.map((e) => e.member.id)).toEqual([1]);
    expect(t.insights.squads).toEqual([{ squad: "Alpha", engineers: 1, pct: expect.any(Number) }]);
  });
  it("project filter: only that project's issues feed the numerator, capacity is the same", () => {
    const all = buildTrend({ ...base, members: [ann] });
    const onlyB = buildTrend({ ...base, members: [ann], projectKeys: ["EPIC-B"] });
    expect(marchOf(all, 1).capacityHours).toBe(marchOf(onlyB, 1).capacityHours);
    expect(marchOf(onlyB, 1).workloadHours).toBe(9);
    expect(marchOf(all, 1).workloadHours).toBe(18);
  });
  it("an engineer with no work in the chosen project has a real 0% (they have recorded history), not N/A", () => {
    const t = buildTrend({ ...base, members: [bob], projectKeys: ["EPIC-B"] });
    expect(marchOf(t, 2)).toMatchObject({ status: "ok", pct: 0 });
  });
  it("combined filters: engineer and project together", () => {
    const t = buildTrend({ ...base, members: [bob], projectKeys: ["EPIC-A"] });
    expect(marchOf(t, 2).workloadHours).toBe(9);
    expect(marchOf(t, 2).capacityHours).toBe(110);
  });
  it("clearing the filters restores the overall view, identical to never filtering", () => {
    const never = buildTrend({ ...base, members: [ann, bob] });
    const cleared = buildTrend({ ...base, members: [ann, bob], projectKeys: [] });
    expect(cleared).toEqual(never);
  });
  it("an issue listed twice counts once", () => {
    const dup = [{ key: "E1", issues: rows[0].issues }, { key: "E2", issues: rows[0].issues }];
    expect(marchOf(buildTrend({ ...base, rows: dup, members: [ann] }), 1).workloadHours).toBe(9);
  });
  it("insights name evidence, with neutral bands", () => {
    const t = buildTrend({ ...base, members: [ann, bob] });
    expect(t.insights.highestAvg?.name).toBe("Ann");
    expect(t.insights.lowestAvg?.name).toBe("Bob");
    expect(t.insights.distribution.noData).toBe(0);
    expect(insightsOf([]).highestAvg).toBeNull();
  });
});
