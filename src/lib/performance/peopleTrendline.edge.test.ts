import { describe, expect, it, vi } from "vitest";
import { testCfg, testIssue } from "@/lib/performance/test-fixtures";
import { createPrismaMock } from "@/test/harness";
import { bucketKeys, classifyTrend, describeBuckets, TREND_RULE, type TrendBucket } from "./peopleTrendline";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
const { buildPeopleTrendline } = await import("./peopleTrendlineData");
type PersonTrendInput = import("./peopleTrendlineData").PersonTrendInput;
type TrendSources = import("./peopleTrendlineData").TrendSources;

const person = (over: Partial<PersonTrendInput> = {}): PersonTrendInput => ({ user_id: 1, name: "A", role: "Engineer", tribe: null, squad: null, isQa: false, jiraAccountId: null, githubLogin: null, table: {}, ...over });
const sources = (through: string | null): TrendSources => ({ jira: { through }, confluence: { through: null, byAccount: null }, github: { through: null, byLogin: null } });

const flags = (n: number, warmup: number, over: Record<number, Partial<TrendBucket>> = {}): TrendBucket[] =>
  Array.from({ length: n }, (_, i) => ({ key: `k${i}`, end: `e${i}`, partial: false, missing: false, warmup: i < warmup, ...over[i] }));

describe("ramp-up exclusion is the same everywhere", () => {
  it("rule constants: weeks 3, months 1", () => {
    expect(TREND_RULE.week.warmup).toBe(3);
    expect(TREND_RULE.month.warmup).toBe(1);
  });
  it("describeBuckets marks exactly the first 3 weeks / first 1 month", () => {
    const w = describeBuckets({ start: "2026-09-07", end: "2026-11-15", unit: "week", today: "2026-12-01", syncedThrough: null });
    expect(w.filter((b) => b.warmup).map((b) => b.key)).toEqual(["2026-09-07", "2026-09-14", "2026-09-21"]);
    const m = describeBuckets({ start: "2026-01-01", end: "2026-11-30", unit: "month", today: "2026-12-01", syncedThrough: null });
    expect(m.filter((b) => b.warmup).map((b) => b.key)).toEqual(["2026-01-01"]);
  });
  it("a huge value in a ramp-up bucket never moves the label", () => {
    const v = [999, 999, 999, 5, 5, 5, 5, 5, 5];
    expect(classifyTrend(v, flags(9, 3), "week", "completed_points").direction).toBe("steady");
    expect(classifyTrend(v, flags(9, 3), "week", "completed_points").baseline).toBe(5);
  });
  it("exactly enough history: 3 ramp-up + 4 usable weeks is the smallest range with a label", () => {
    expect(classifyTrend([0, 0, 0, 5, 5, 9, 9], flags(7, 3), "week", "completed_points").direction).toBe("rising");
    expect(classifyTrend([0, 0, 0, 5, 9, 9], flags(6, 3), "week", "completed_points").direction).toBe("na");
  });
});

describe("comparison windows", () => {
  it("weeks: recent = last 2, baseline = the 4 before them; older weeks are ignored", () => {
    // 20 would be in the baseline if the window were 5 or more
    const v = [0, 0, 0, 20, 5, 5, 5, 5, 11, 11];
    const r = classifyTrend(v, flags(10, 3), "week", "completed_points");
    expect(r.recent).toBe(11);
    expect(r.baseline).toBe(5);
    expect(r.direction).toBe("rising");
  });
  it("weeks: the baseline may be as short as 2 buckets", () => {
    const r = classifyTrend([0, 0, 0, 4, 4, 9, 9], flags(7, 3), "week", "completed_points");
    expect(r.baseline).toBe(4);
    expect(classifyTrend([0, 0, 0, 4, 9, 9], flags(6, 3), "week", "completed_points").direction).toBe("na");
  });
  it("months: recent = last 1, baseline = the 3 before it; older months are ignored", () => {
    const v = [0, 99, 10, 10, 10, 20];
    const r = classifyTrend(v, flags(6, 1), "month", "completed_points");
    expect(r.recent).toBe(20);
    expect(r.baseline).toBe(10);
    expect(r.direction).toBe("rising");
  });
  it("months: needs 3 usable months (1 recent + 2 baseline) after the ramp-up month", () => {
    expect(classifyTrend([0, 10, 20], flags(3, 1), "month", "completed_points").direction).toBe("na");
    expect(classifyTrend([0, 10, 10, 20], flags(4, 1), "month", "completed_points").direction).toBe("rising");
  });
  it("the 25% share governs on a large base (baseline 100: +/-25 is the line)", () => {
    const at = (x: number) => classifyTrend([0, 0, 0, 100, 100, 100, 100, x, x], flags(9, 3), "week", "completed_points").direction;
    expect(at(120)).toBe("steady");
    expect(at(125)).toBe("rising");
    expect(at(80)).toBe("steady");
    expect(at(75)).toBe("falling");
  });
  it("the absolute floor governs on a small base (baseline 2: 25% is 0.5, floor is 2 points / 1 task)", () => {
    const at = (x: number, m: "completed_points" | "completed_tasks") => classifyTrend([0, 0, 0, 2, 2, 2, 2, x, x], flags(9, 3), "week", m).direction;
    expect(at(3, "completed_points")).toBe("steady");
    expect(at(4, "completed_points")).toBe("rising");
    expect(at(3, "completed_tasks")).toBe("rising");
  });
  it("skips partial and missing buckets rather than reading them", () => {
    const b = flags(11, 3, { 9: { partial: true }, 10: { missing: true } });
    const r = classifyTrend([0, 0, 0, 5, 5, 5, 5, 11, 11, 2, null], b, "week", "completed_points");
    expect(r.recent).toBe(11);
    expect(r.direction).toBe("rising");
  });
});

describe("year boundaries", () => {
  it("weeks run Monday to Sunday across New Year with no gap or repeat", () => {
    const k = bucketKeys("2025-12-15", "2026-01-12", "week");
    expect(k).toEqual(["2025-12-15", "2025-12-22", "2025-12-29", "2026-01-05", "2026-01-12"]);
  });
  it("months roll over December to January", () => {
    expect(bucketKeys("2025-11-20", "2026-02-03", "month")).toEqual(["2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01"]);
  });
  it("a range across the year end keeps every completed issue in the right week", () => {
    const issues = [
      testIssue({ issueKey: "Y-1", assigneeId: 1, createdDate: "2025-12-20", resolutionDate: "2025-12-31", statusName: "Done", storyPoint: 3, estimatedStoryPoint: 3 }), // week of 12-29
      testIssue({ issueKey: "Y-2", assigneeId: 1, createdDate: "2025-12-21", resolutionDate: "2026-01-01", statusName: "Done", storyPoint: 2, estimatedStoryPoint: 2 }), // same week, next year
      testIssue({ issueKey: "Y-3", assigneeId: 1, createdDate: "2025-12-22", resolutionDate: "2026-01-05", statusName: "Done", storyPoint: 4, estimatedStoryPoint: 4 }), // week of 01-05
    ];
    const t = buildPeopleTrendline({
      cfg: testCfg(), issues, start: "2025-12-15", end: "2026-01-18", today: "2026-02-01", sources: sources(null),
      people: [person()],
    });
    const at = (k: string) => t.buckets.jira!.findIndex((b) => b.key === k);
    const s = t.people[0].series;
    expect(s.completed_points![at("2025-12-29")]).toBe(5);
    expect(s.completed_tasks![at("2025-12-29")]).toBe(2);
    expect(s.completed_points![at("2026-01-05")]).toBe(4);
    expect(s.completed_points!.reduce<number>((a, v) => a + (v ?? 0), 0)).toBe(9);
    // created weeks cross the year too: 12-20 (Sat) is the week of 12-15, 12-21 (Sun) the same, 12-22 the week of 12-22
    expect(s.assigned_points![at("2025-12-15")]).toBe(5);
    expect(s.assigned_points![at("2025-12-22")]).toBe(4);
  });
  it("a 12-month calendar-year range uses months and Jan..Dec buckets", () => {
    const b = describeBuckets({ start: "2025-01-01", end: "2025-12-31", unit: "month", today: "2026-03-01", syncedThrough: null });
    expect(b.map((x) => x.key.slice(5, 7))).toEqual(["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]);
    expect(b.every((x) => !x.partial)).toBe(true);
  });
});

describe("a truncated source is unknown before its oldest retained row, never zero", () => {
  it("describeBuckets: weeks wholly before dataFrom are missing, the straddling week is partial", () => {
    const b = describeBuckets({ start: "2026-09-01", end: "2026-11-20", unit: "week", today: "2026-11-20", syncedThrough: null, dataFrom: "2026-09-11" });
    expect(b.filter((x) => x.missing).map((x) => x.key)).toEqual(["2026-08-31"]);
    expect(b.find((x) => x.key === "2026-09-07")).toMatchObject({ missing: false, partial: true });
    expect(b.find((x) => x.key === "2026-09-14")).toMatchObject({ missing: false, partial: false });
  });
  it("the builder nulls GitHub weeks before the cut and leaves Jira alone; the trend skips them", () => {
    const gh = new Map([["alice-gh", new Map([["2026-09-14", 3]])]]);
    const t = buildPeopleTrendline({
      cfg: testCfg(), issues: [], start: "2026-09-01", end: "2026-11-20", today: "2026-11-20",
      people: [person({ githubLogin: "alice-gh" })],
      sources: { jira: { through: null }, confluence: { through: null, byAccount: null }, github: { through: null, from: "2026-09-11", byLogin: gh } },
    });
    const prs = t.people[0].series.github_prs!;
    expect(prs[0]).toBeNull(); // the week of 08-31 is before the cut
    expect(prs[1]).toBe(0); // the straddling week reads 0 but is flagged partial, so it never feeds a label
    expect(t.buckets.github![1].partial).toBe(true);
    expect(t.people[0].series.completed_points!.every((v) => v === 0)).toBe(true); // Jira has no gap
    expect(t.buckets.jira!.some((b) => b.missing)).toBe(false);
  });
});

describe("missing sync data is never a zero", () => {
  it("every person's value for an unsynced bucket is null, never 0, even with no issues at all", () => {
    const t = buildPeopleTrendline({ cfg: testCfg(), issues: [], start: "2026-11-02", end: "2026-11-22", today: "2026-11-22", sources: sources("2026-11-08"), people: [person(), person({ user_id: 2, name: "B" })] });
    for (const p of t.people) {
      expect(p.series.completed_points!.map((v) => v === null)).toEqual([false, true, true]);
      expect(p.series.completed_tasks!.map((v) => v === null)).toEqual([false, true, true]);
      expect(p.series.defects!.map((v) => v === null)).toEqual([false, true, true]);
    }
  });
  it("a synced bucket with no completions is a real 0", () => {
    const t = buildPeopleTrendline({ cfg: testCfg(), issues: [], start: "2026-11-02", end: "2026-11-22", today: "2026-11-22", sources: sources("2026-11-22"), people: [person()] });
    expect(t.people[0].series.completed_points).toEqual([0, 0, 0]);
  });
  it("missing buckets never feed the trend (null is skipped, not read as 0)", () => {
    const b = flags(10, 3, { 8: { missing: true }, 9: { missing: true } });
    const r = classifyTrend([0, 0, 0, 6, 6, 6, 6, 6, null, null], b, "week", "completed_points");
    expect(r.direction).toBe("steady"); // 5 usable weeks; the two unsynced weeks are not read as a drop to 0
    expect(r.recent).toBe(6);
  });
  it("without a known sync day nothing is called missing (documented risk)", () => {
    const t = buildPeopleTrendline({ cfg: testCfg(), issues: [], start: "2026-11-02", end: "2026-11-22", today: "2026-11-22", sources: sources(null), people: [person()] });
    expect(t.people[0].series.completed_points!.every((v) => v === 0)).toBe(true);
  });
});
