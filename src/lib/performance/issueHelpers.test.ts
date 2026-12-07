import { describe, expect, it } from "vitest";
import * as helpers from "@/lib/performance/issueHelpers";
import * as issues from "@/lib/performance/issues";
import * as rollupSort from "@/lib/performance/rollupSort";
import * as team from "@/lib/performance/team";
import { testCfg } from "@/lib/performance/test-fixtures";

// issueHelpers.ts / rollupSort.ts were split out of issues.ts / team.ts so client components can import them without
// Prisma. The old modules must keep exporting the very same functions for the ~45 server importers.
describe("re-exports keep the original module surface", () => {
  const names = [
    "splitLabels",
    "effectiveSP",
    "isExcludedStatus",
    "classifyStatus",
    "classifyEstimation",
    "isQaUser",
    "issueMatchesUser",
    "inDateScope",
    "parsePerson",
    "parseChartTimeInStatus",
  ] as const;

  it.each(names)("issues.%s is the issueHelpers function", (name) => {
    expect(typeof helpers[name]).toBe("function");
    expect(issues[name]).toBe(helpers[name]);
  });

  it("team.sortRollupRows is the rollupSort function", () => {
    expect(team.sortRollupRows).toBe(rollupSort.sortRollupRows);
  });
});

describe("splitLabels", () => {
  it("splits, trims and drops empties", () => {
    expect(helpers.splitLabels("a, b ,, c")).toEqual(["a", "b", "c"]);
  });
  it("returns [] for null, undefined and empty", () => {
    expect(helpers.splitLabels(null)).toEqual([]);
    expect(helpers.splitLabels(undefined)).toEqual([]);
    expect(helpers.splitLabels("")).toEqual([]);
  });
});

describe("isExcludedStatus", () => {
  it("matches configured patterns case-insensitively as substrings", () => {
    const cfg = testCfg();
    expect(helpers.isExcludedStatus("Cancelled", cfg)).toBe(true);
    expect(helpers.isExcludedStatus("REJECTED by QA", cfg)).toBe(true);
    expect(helpers.isExcludedStatus("In Progress", cfg)).toBe(false);
  });
  it("ignores % wildcards in patterns", () => {
    expect(helpers.isExcludedStatus("Dropped", testCfg({ excludedStatusPatterns: ["%drop%"] }))).toBe(true);
  });
});

describe("issueMatchesUser", () => {
  it("matches the assignee for everyone", () => {
    expect(helpers.issueMatchesUser({ assigneeId: 7, testerId: null }, 7, false)).toBe(true);
    expect(helpers.issueMatchesUser({ assigneeId: 8, testerId: null }, 7, false)).toBe(false);
  });
  it("matches the tester only for QA users", () => {
    expect(helpers.issueMatchesUser({ assigneeId: 8, testerId: 7 }, 7, true)).toBe(true);
    expect(helpers.issueMatchesUser({ assigneeId: 8, testerId: 7 }, 7, false)).toBe(false);
  });
});

describe("parsePerson", () => {
  it("returns null for empty input", () => {
    expect(helpers.parsePerson(null)).toBeNull();
    expect(helpers.parsePerson("   ")).toBeNull();
  });
  it("reads a Jira user object (camelCase and snake_case)", () => {
    expect(helpers.parsePerson('{"accountId":"acc-1","displayName":"Jane Doe"}')).toEqual({ accountId: "acc-1", name: "Jane Doe" });
    expect(helpers.parsePerson('{"account_id":"acc-2","display_name":"Budi"}')).toEqual({ accountId: "acc-2", name: "Budi" });
  });
  it("takes the first element of an array", () => {
    expect(helpers.parsePerson('[{"accountId":"a","displayName":"First"},{"accountId":"b"}]')).toEqual({ accountId: "a", name: "First" });
  });
  it("treats anything else as a plain name, including malformed JSON", () => {
    expect(helpers.parsePerson("  Siti Rahma ")).toEqual({ accountId: null, name: "Siti Rahma" });
    expect(helpers.parsePerson("{not json")).toEqual({ accountId: null, name: "{not json" });
  });
});

describe("parseChartTimeInStatus", () => {
  const cfg = testCfg();

  it("returns null for empty or unrecognised input", () => {
    expect(helpers.parseChartTimeInStatus(null, cfg)).toBeNull();
    expect(helpers.parseChartTimeInStatus("  ", cfg)).toBeNull();
    expect(helpers.parseChartTimeInStatus("42", cfg)).toBeNull();
    expect(helpers.parseChartTimeInStatus("plain text", cfg)).toBeNull();
  });

  it("sums in-progress seconds from an array of {status, seconds}", () => {
    const raw = JSON.stringify([
      { status: "In Progress", seconds: 100 },
      { status: "In Progress", seconds: 50.4 },
      { status: "Done", seconds: 999 }, // done never counts
      { status: "Cancelled", seconds: 999 }, // excluded never counts
    ]);
    expect(helpers.parseChartTimeInStatus(raw, cfg)).toBe(150);
  });

  it("reads a status-keyed object and ignores non-positive or non-numeric values", () => {
    expect(helpers.parseChartTimeInStatus('{"In Progress":200,"To Do":500,"Review in progress":-5,"x in progress":"9"}', cfg)).toBe(200);
  });

  it("reads Jira's encoded string, resolving status ids through the name map", () => {
    const raw = "10_*:*_1_*:*_60000_*|*_20_*:*_1_*:*_5000_*|*_30_*:*_1_*:*_9000";
    const names = new Map([
      ["10", "In Progress"],
      ["20", "Done"],
    ]); // 30 is unresolvable and must be skipped
    expect(helpers.parseChartTimeInStatus(raw, cfg, names)).toBe(60);
  });

  it("skips status ids listed in excludeTimeInStatusReferenceIds", () => {
    const raw = "10_*:*_1_*:*_60000";
    const names = new Map([["10", "In Progress"]]);
    expect(helpers.parseChartTimeInStatus(raw, testCfg({ excludeTimeInStatusReferenceIds: ["10"] }), names)).toBeNull();
  });

  it("returns null when nothing counts as in progress", () => {
    expect(helpers.parseChartTimeInStatus('[{"status":"Done","seconds":10}]', cfg)).toBeNull();
  });
});

describe("rollupSort helpers", () => {
  it("signedCmp flips the sign for desc only", () => {
    expect(rollupSort.signedCmp(3, "asc")).toBe(3);
    expect(rollupSort.signedCmp(3, "desc")).toBe(-3);
  });
  it("finiteNumber coerces anything that is not a finite number to 0", () => {
    expect(rollupSort.finiteNumber(4.5)).toBe(4.5);
    for (const v of [NaN, Infinity, "3", null, undefined]) expect(rollupSort.finiteNumber(v)).toBe(0);
  });
});
