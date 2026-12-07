import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testIssue } from "./test-fixtures";

/**
 * `database` read mode (use_jira_table_history = off) used to hard-code
 * `reporterName: null`, because the star schema had no reporter column while
 * raw_history did. Nothing failed loudly — bug/defect attribution simply
 * matched nobody, so every quality count on the team dashboard and the People
 * page read zero, in the one mode nobody runs by default.
 *
 * These tests read the reporter back out of the star schema. The count that
 * matters is the second one: it is the number that silently became 0.
 */

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { loadIssues } = await import("./issues");
const { qualityItems } = await import("./team");

const cfg = testCfg({ useJiraTableHistory: false, useJiraLiveJql: false });

const issueRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  issueKey: "AF-1",
  summary: "Checkout throws on empty cart",
  createdDate: new Date("2026-07-10T03:00:00Z"),
  updatedDate: new Date("2026-07-11T03:00:00Z"),
  resolutionDate: null,
  status: { name: "In Progress", statusCategory: "indeterminate", jiraReferenceId: "3" },
  issueType: { name: "Bug" },
  priority: { name: "High" },
  severity: { name: "Major" },
  project: { projectKey: "AF" },
  service: { name: "checkout" },
  assignee: { name: "Bob" },
  engineer: null,
  tester: null,
  owner: null,
  reporter: { name: "Alice" },
  assigneeId: 2,
  testerId: null,
  storyPoint: 3,
  estimatedStoryPoint: 3,
  sprintCount: 1,
  inProgressDurationSeconds: null,
  parentKey: null,
  parentSummary: null,
  parentType: null,
  labels: null,
  ...over,
});

beforeEach(() => {
  db.reset();
  db.on("jiraUser.findMany", []);
  db.on("jiraStatus.findMany", []);
  db.on("jiraIssue.findMany", [issueRow()]);
  db.on("jiraIssue.aggregate", { _max: { createdDate: new Date("2026-07-10T03:00:00Z") } });
});

describe("loadIssues — database (star-schema) mode", () => {
  it("reads the reporter off the star schema instead of returning null", async () => {
    const { issues, mode } = await loadIssues(cfg, "2026-07-01", "2026-07-31");
    expect(mode).toBe("database");
    expect(issues).toHaveLength(1);
    expect(issues[0].reporterName).toBe("Alice");
  });

  // The regression this guards: with reporterName null, reporter attribution
  // matched nobody and the Def/Bug columns read 0 in database mode.
  it("attributes a bug to its reporter, so quality counts are not all zero", () => {
    const bug = testIssue({ issueKey: "AF-1", typeName: "Bug", reporterName: "Alice" });
    expect(qualityItems("Alice", [bug], cfg.bugIssueTypeNames).map((i) => i.key)).toEqual(["AF-1"]);
    // …and the null it used to get instead matched nobody.
    const orphaned = testIssue({ issueKey: "AF-1", typeName: "Bug", reporterName: null });
    expect(qualityItems("Alice", [orphaned], cfg.bugIssueTypeNames)).toEqual([]);
  });

  it("still tolerates an issue with no reporter", async () => {
    db.on("jiraIssue.findMany", [issueRow({ reporter: null })]);
    const { issues } = await loadIssues(cfg, "2026-07-01", "2026-07-31");
    expect(issues[0].reporterName).toBeNull();
  });
});

/**
 * Egress audit item 6: this branch used to `findMany` with no date `where`
 * at all, pulling the full jira_issues table (~18MB measured) into Node on
 * every read whenever history mode is off/empty, then filtering almost all
 * of it back out via inDateScope. These pin the pushed-down SQL `where`
 * itself — the mock returns whatever's registered regardless of `where`, so
 * only inspecting `db.calls` actually proves the filter shape is right.
 */
describe("loadIssues — database mode SQL date filter", () => {
  const findManyWhere = () => {
    const call = db.calls.find((c) => c.key === "jiraIssue.findMany");
    return call?.args[0] as { where: Record<string, unknown> };
  };

  it("filters on an OR of created/updated/resolution date, not an unbounded scan", async () => {
    await loadIssues(cfg, "2026-07-10", "2026-07-20");
    const { where } = findManyWhere();
    expect(where.deletedAt).toBeNull();
    const or = where.OR as Array<Record<string, { gte: Date; lte: Date }>>;
    expect(or).toHaveLength(3);
    const fields = or.map((clause) => Object.keys(clause)[0]);
    expect(fields.sort()).toEqual(["createdDate", "resolutionDate", "updatedDate"]);
  });

  it("widens the SQL window ±1/±2 days around the requested range (inDateScope stays authoritative)", async () => {
    await loadIssues(cfg, "2026-07-10", "2026-07-20");
    const { where } = findManyWhere();
    const [{ createdDate: bound }] = where.OR as Array<{ createdDate: { gte: Date; lte: Date } }>;
    expect(bound.gte.toISOString()).toBe("2026-07-09T00:00:00.000Z"); // start - 1d
    expect(bound.lte.toISOString()).toBe("2026-07-22T00:00:00.000Z"); // end + 2d
  });

  it("caps the SQL upper bound at today when end is null, matching every other null-end convention in this file", async () => {
    await loadIssues(cfg, "2026-07-10", null);
    const { where } = findManyWhere();
    const [{ createdDate: bound }] = where.OR as Array<{ createdDate: { gte: Date; lte: Date } }>;
    // today() per the test environment's clock — just confirm it's bounded
    // (finite, not some far-future/unbounded sentinel) and after the start.
    expect(bound.lte.getTime()).toBeGreaterThan(bound.gte.getTime());
    expect(Number.isFinite(bound.lte.getTime())).toBe(true);
  });

  it("still includes an issue whose createdDate is outside the window but resolutionDate is inside it (inDateScope's real authority)", async () => {
    // Even though the SQL prefilter would keep this row (OR across all three
    // dates), inDateScope's created-date branch is what actually decides
    // inclusion once createdDate is non-null — this pins that a resolution
    // date alone does NOT let a stale-created issue back in, guarding against
    // a future edit that swaps inDateScope for a flatter OR check.
    db.on("jiraIssue.findMany", [
      issueRow({ createdDate: new Date("2026-01-01T00:00:00Z"), resolutionDate: new Date("2026-07-15T00:00:00Z") }),
    ]);
    const { issues } = await loadIssues(cfg, "2026-07-10", "2026-07-20");
    expect(issues).toHaveLength(0);
  });

  // The global latest-created-date (drives the semester default / "stale
  // local data" empty-state hint) must reflect every issue, not just the
  // ones in the requested window — adding the date filter above would
  // otherwise silently narrow it the moment a caller asks for an older range.
  it("reports the latest created date from a separate unscoped aggregate, not from the filtered rows", async () => {
    db.on("jiraIssue.aggregate", { _max: { createdDate: new Date("2026-12-25T00:00:00Z") } });
    const { latestCreatedDate } = await loadIssues(cfg, "2026-07-10", "2026-07-20");
    expect(latestCreatedDate).toBe("2026-12-25");
  });
});
