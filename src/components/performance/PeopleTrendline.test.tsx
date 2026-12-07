import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PeopleTrendline from "./PeopleTrendline";
import { bucketEnd, bucketKeys, canViewPeopleTrendline, classifyTrend, describeBuckets, niceMax, pickGranularity, type TrendBucket } from "@/lib/performance/peopleTrendline";

describe("canViewPeopleTrendline", () => {
  it.each([["admin", true], ["manager", true], ["supervisor", false], ["user", false]])("role %s -> %s", (role, ok) => {
    expect(canViewPeopleTrendline(role)).toBe(ok);
  });
});

describe("buckets", () => {
  it("weeks start on Monday and cover the range; months on the 1st", () => {
    expect(bucketKeys("2026-11-04", "2026-11-20", "week")).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(bucketKeys("2026-09-15", "2026-11-20", "month")).toEqual(["2026-09-01", "2026-10-01", "2026-11-01"]);
    expect(bucketEnd("2026-02-01", "month")).toBe("2026-02-28");
    expect(bucketEnd("2026-11-16", "week")).toBe("2026-11-22");
  });
  it("granularity", () => {
    expect(pickGranularity("2026-10-01", "2026-11-20")).toBe("week");
    expect(pickGranularity("2026-01-01", "2026-11-20")).toBe("month");
  });
  it("flags the first bucket ramp-up/partial, the current week partial, and weeks after the sync missing", () => {
    const b = describeBuckets({ start: "2026-11-04", end: "2026-11-20", unit: "week", today: "2026-11-20", syncedThrough: "2026-11-10" });
    expect(b.map((x) => [x.key, x.partial, x.missing, x.warmup])).toEqual([
      ["2026-11-02", true, false, true],
      ["2026-11-09", true, false, true],
      ["2026-11-16", true, true, true],
    ]);
  });
  it("without a known sync day nothing is called missing", () => {
    expect(describeBuckets({ start: "2026-11-02", end: "2026-11-20", unit: "week", today: "2026-11-20", syncedThrough: null }).some((x) => x.missing)).toBe(false);
  });
  it("a week that ended on or before the end is complete", () => {
    const b = describeBuckets({ start: "2026-11-02", end: "2026-11-22", unit: "week", today: "2026-11-30", syncedThrough: null });
    expect(b.every((x) => !x.partial)).toBe(true);
  });
});

describe("classifyTrend", () => {
  const mk = (n: number): TrendBucket[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, end: `e${i}`, partial: false, missing: false, warmup: i < 3 }));
  const dir = (v: (number | null)[], b = mk(v.length), m: "completed_points" | "completed_tasks" = "completed_points") => classifyTrend(v, b, "week", m).direction;

  it("rising / falling / steady on complete post-warm-up weeks", () => {
    expect(dir([0, 0, 0, 5, 5, 5, 5, 9, 9])).toBe("rising");
    expect(dir([0, 0, 0, 9, 9, 9, 9, 4, 4])).toBe("falling");
    expect(dir([0, 0, 0, 5, 5, 5, 5, 5.5, 5])).toBe("steady");
  });
  it("N/A without enough history, with the reason", () => {
    const r = classifyTrend([0, 0, 0, 5, 5, 9], mk(6), "week", "completed_points");
    expect(r.direction).toBe("na");
    expect(r.reason).toContain("Not enough history");
    expect(dir([])).toBe("na");
  });
  it("the ramp-up weeks never decide the label", () => {
    expect(dir([0, 0, 0, 5, 5, 5, 5, 5, 5])).toBe("steady");
  });
  it("an incomplete current week and a missing week are ignored, not read as a drop", () => {
    const b = mk(9);
    b[8] = { ...b[8], partial: true };
    expect(dir([0, 0, 0, 5, 5, 5, 5, 5, 1], b)).toBe("steady");
    const m = mk(9);
    m[8] = { ...m[8], missing: true };
    expect(dir([0, 0, 0, 5, 5, 5, 5, 5, null], m)).toBe("steady");
  });
  it("a zero baseline needs a meaningful absolute change", () => {
    expect(dir([0, 0, 0, 0, 0, 0, 0, 1, 1])).toBe("steady");
    expect(dir([0, 0, 0, 0, 0, 0, 0, 5, 5])).toBe("rising");
    expect(dir([0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe("steady");
    expect(dir([0, 0, 0, 0, 0, 0, 0, 1, 1], mk(9), "completed_tasks")).toBe("rising");
  });
  it("sparse data: small absolute moves on a small base are steady", () => {
    expect(dir([0, 0, 0, 1, 0, 1, 0, 1, 1])).toBe("steady");
  });
  it("months use their own rule", () => {
    const b: TrendBucket[] = Array.from({ length: 5 }, (_, i) => ({ key: `m${i}`, end: `e${i}`, partial: false, missing: false, warmup: i < 1 }));
    expect(classifyTrend([0, 10, 10, 10, 20], b, "month", "completed_points").direction).toBe("rising");
  });
});

describe("niceMax", () => {
  it("rounds up to 1, 2, 2.5, 5 or 10 times a power of ten", () => {
    expect([0, 0.4, 1, 3, 7, 12, 18, 23, 51, 1002].map(niceMax)).toEqual([1, 0.5, 1, 5, 10, 20, 20, 25, 100, 2000]);
  });
});

describe("PeopleTrendline views", () => {
  it.each([["people", "People trendline"], ["squads", "Squad trendline"], ["tribes", "Tribe trendline"]] as const)("%s view is titled %s", (view, title) => {
    const out = renderToStaticMarkup(<PeopleTrendline query="start_date=2026-11-01" view={view} />);
    expect(out).toContain(`aria-label="${title}"`);
    expect(out).toContain(`>${title}</h3>`);
    expect(out).toContain("Admin &amp; Manager only");
  });
});

describe("PeopleTrendline render", () => {
  it("renders the collapsible header and a loading state first", () => {
    const out = renderToStaticMarkup(<PeopleTrendline query="start_date=2026-11-01" />);
    expect(out).toContain("People trendline");
    expect(out).toContain('aria-expanded="true"');
    expect(out).toContain("Loading the people trendline");
    expect(out).toContain('aria-pressed="true"');
  });
});
