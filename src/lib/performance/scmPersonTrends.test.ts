import { describe, expect, it } from "vitest";
import {
  bucketStart,
  buildScmPersonRowsFromCounts,
  enumerateBuckets,
  reviveScmPersonCounts,
  serializeScmPersonCounts,
  type ScmPersonCounts,
} from "@/lib/performance/scmPersonTrends";

describe("bucketStart", () => {
  it("snaps a week to its Monday (UTC), matching Postgres date_trunc('week')", () => {
    // 2026-08-05 is a Wednesday → Monday is 2026-08-03.
    expect(bucketStart(new Date("2026-08-05T12:00:00Z"), "week")).toBe("2026-08-03");
    // A Monday stays put.
    expect(bucketStart(new Date("2026-08-03T00:00:00Z"), "week")).toBe("2026-08-03");
    // A Sunday snaps back to the prior Monday.
    expect(bucketStart(new Date("2026-08-02T23:59:59Z"), "week")).toBe("2026-07-27");
  });
  it("snaps a month to the 1st", () => {
    expect(bucketStart(new Date("2026-08-19T00:00:00Z"), "month")).toBe("2026-08-01");
  });
});

describe("enumerateBuckets", () => {
  it("lists each Monday across the range inclusive", () => {
    const keys = enumerateBuckets(new Date("2026-08-03T00:00:00Z"), new Date("2026-08-20T00:00:00Z"), "week");
    expect(keys).toEqual(["2026-08-03", "2026-08-10", "2026-08-17"]);
  });
  it("lists each month across the range", () => {
    const keys = enumerateBuckets(new Date("2026-06-15T00:00:00Z"), new Date("2026-08-02T00:00:00Z"), "month");
    expect(keys).toEqual(["2026-06-01", "2026-07-01", "2026-08-01"]);
  });
});

const START = new Date("2026-08-03T00:00:00Z");
const END = new Date("2026-08-09T00:00:00Z");

function countsOf(entries: Record<string, { prs_merged?: number; commits?: number }>): ScmPersonCounts {
  const map: ScmPersonCounts = new Map();
  for (const [login, v] of Object.entries(entries)) {
    map.set(login, {
      prs_merged: new Map(v.prs_merged ? [["2026-08-03", v.prs_merged]] : []),
      commits: new Map(v.commits ? [["2026-08-03", v.commits]] : []),
      tasks_closed: new Map(),
      reviews: new Map(),
      comments: new Map(),
    });
  }
  return map;
}

describe("buildScmPersonRowsFromCounts", () => {
  it("keeps only visible logins, mapping name/division from the roster", () => {
    const perLogin = countsOf({ ada: { prs_merged: 3 }, budi: { commits: 2 } });
    const rows = buildScmPersonRowsFromCounts({
      perLogin,
      start: START,
      end: END,
      granularity: "week",
      roster: [{ login: "ada", name: "Ada", division: "Platform" }],
      visibleLogins: new Set(["ada"]),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ login: "ada", name: "Ada", division: "Platform", mapped: true, total: 3 });
  });

  it("falls back to @login and mapped:false for an unrostered person", () => {
    const perLogin = countsOf({ zed: { commits: 1 } });
    const rows = buildScmPersonRowsFromCounts({
      perLogin,
      start: START,
      end: END,
      granularity: "week",
      roster: [],
      visibleLogins: null,
    });
    expect(rows[0]).toMatchObject({ login: "zed", name: "@zed", division: null, mapped: false });
  });

  it("drops logins with zero current-period activity", () => {
    const perLogin = countsOf({ ada: {} });
    const rows = buildScmPersonRowsFromCounts({
      perLogin,
      start: START,
      end: END,
      granularity: "week",
      roster: [],
      visibleLogins: null,
    });
    expect(rows).toEqual([]);
  });

  it("ranks by total descending", () => {
    const perLogin = countsOf({ ada: { commits: 1 }, budi: { commits: 5 } });
    const rows = buildScmPersonRowsFromCounts({
      perLogin,
      start: START,
      end: END,
      granularity: "week",
      roster: [],
      visibleLogins: null,
    });
    expect(rows.map((r) => r.login)).toEqual(["budi", "ada"]);
  });
});

describe("serializeScmPersonCounts / reviveScmPersonCounts", () => {
  it("round-trips through a JSON-safe shape", () => {
    const perLogin = countsOf({ ada: { prs_merged: 2, commits: 1 } });
    const revived = reviveScmPersonCounts(
      JSON.parse(JSON.stringify(serializeScmPersonCounts(perLogin)))
    );
    expect(revived.get("ada")?.prs_merged.get("2026-08-03")).toBe(2);
    expect(revived.get("ada")?.commits.get("2026-08-03")).toBe(1);
  });
});
