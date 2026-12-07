import { describe, expect, it } from "vitest";
import {
  applyTrackerFilters,
  extractTrackerPeopleOptions,
  getMissingDescriptionFields,
  getMissingFields,
  isTestExecutionLink,
  missingDescriptionFieldsFor,
  parseExcludedFields,
  parseTrackerParams,
  sortTrackerRows,
  trackerParamsToQuery,
  trackerProjectCounts,
  trackerTabCounts,
  trackerYears,
  TRACKER_DESCRIPTION_SYNCED,
  type TrackerRow,
} from "./qaTracker";

const LABELS = { acLabels: ["ac-related"], nonAcLabels: ["non-ac-related"] };

function row(over: Partial<TrackerRow> = {}): TrackerRow {
  return {
    key: "CHK-1",
    project: "CHK",
    summary: "Checkout fails",
    issueType: "Bug",
    kind: "bug",
    status: "Open",
    reporter: "Rina",
    assignee: null,
    jiraDeletedAt: null,
    jiraMovedToKey: null,
    jiraVerifiedAt: null, jiraMissingSince: null, deletedBy: null,
    parentKey: "CHK-100",
    parentSummary: "Epic",
    severity: "Major",
    service: "Payments",
    owner: "Alice",
    labels: ["ac-related"],
    description: null,
    descriptionState: "not_synced",
    descriptionLength: 0,
    linkedIssues: [{ key: "TE-1", type: "Test Execution", testExecution: true }],
    hasTestExecution: true,
    createdDate: "2026-03-01T00:00:00.000Z",
    endDate: null,
    createdYear: 2026,
    ...over,
  };
}

const base = {
  year: 2026 as const,
  project: null,
  excludeProjects: [],
  issueType: null,
  q: null,
  missingField: null,
  reporter: null,
  creator: null,
  owner: null,
};

describe("getMissingFields", () => {
  it("returns nothing for a complete row", () => {
    expect(getMissingFields(row(), LABELS)).toEqual([]);
  });

  it("flags blank parent, severity, service, owner and summary", () => {
    const r = row({ summary: " ", parentKey: null, severity: "", service: null, owner: null });
    expect(getMissingFields(r, LABELS)).toEqual(["summary", "parent", "service", "severity", "owner"]);
  });

  it("treats a row with neither AC nor non-AC label as missing, and non-AC as present", () => {
    expect(getMissingFields(row({ labels: [] }), LABELS)).toEqual(["ac_related_labels"]);
    expect(getMissingFields(row({ labels: ["non-ac-related"] }), LABELS)).toEqual([]);
  });

  it("honours excluded fields", () => {
    expect(getMissingFields(row({ labels: [] }), LABELS, ["ac_related_labels"])).toEqual([]);
  });
});

describe("isTestExecutionLink", () => {
  it("matches on any of the link names, case-insensitively", () => {
    expect(isTestExecutionLink({ linkType: "Test Execution", outwardLabel: "", inwardLabel: "" })).toBe(true);
    expect(isTestExecutionLink({ linkType: "Xray", outwardLabel: "is covered by test EXECUTION", inwardLabel: "" })).toBe(true);
    expect(isTestExecutionLink({ linkType: "Blocks", outwardLabel: "blocks", inwardLabel: "is blocked by" })).toBe(false);
  });
});

describe("applyTrackerFilters", () => {
  const rows = [
    row({ key: "CHK-1" }),
    row({ key: "CHK-2", parentKey: null, hasTestExecution: false }),
    row({ key: "PAY-3", project: "PAY", kind: "defect", issueType: "Defect", summary: "Refund broken", hasTestExecution: false }),
  ];

  it("filters by tab", () => {
    expect(applyTrackerFilters(rows, { ...base, tab: "missing_fields" }, LABELS).map((r) => r.key)).toEqual(["CHK-2"]);
    expect(applyTrackerFilters(rows, { ...base, tab: "no_linked_test" }, LABELS).map((r) => r.key)).toEqual(["CHK-2", "PAY-3"]);
    expect(applyTrackerFilters(rows, { ...base, tab: "all" }, LABELS)).toHaveLength(3);
  });

  it("filters by project, type, search and missing field", () => {
    const all = { ...base, tab: "all" as const };
    expect(applyTrackerFilters(rows, { ...all, project: "PAY" }, LABELS).map((r) => r.key)).toEqual(["PAY-3"]);
    expect(applyTrackerFilters(rows, { ...all, issueType: "defects" }, LABELS).map((r) => r.key)).toEqual(["PAY-3"]);
    expect(applyTrackerFilters(rows, { ...all, q: "refund" }, LABELS).map((r) => r.key)).toEqual(["PAY-3"]);
    expect(applyTrackerFilters(rows, { ...all, missingField: "parent" }, LABELS).map((r) => r.key)).toEqual(["CHK-2"]);
  });

  it("computes tab and project counts", () => {
    expect(trackerTabCounts(rows, base, LABELS)).toEqual({ missing_fields: 1, all: 3, no_linked_test: 2, deleted: 0, potentially_deleted: 0 });
    expect(trackerProjectCounts(rows, base, LABELS)).toEqual([{ project: "CHK", count: 1 }]);
  });
});

describe("sortTrackerRows", () => {
  it("sorts newest first with undated rows last", () => {
    const sorted = sortTrackerRows([
      row({ key: "A", createdDate: null }),
      row({ key: "B", createdDate: "2026-01-01T00:00:00.000Z" }),
      row({ key: "C", createdDate: "2026-05-01T00:00:00.000Z" }),
    ], null, null);
    expect(sorted.map((r) => r.key)).toEqual(["C", "B", "A"]);
  });

  it("sorts by a column in both directions and keeps empty values last", () => {
    const rs = [row({ key: "A", reporter: "Zed" }), row({ key: "B", reporter: null }), row({ key: "C", reporter: "Amy" })];
    expect(sortTrackerRows(rs, "reporter", "asc").map((r) => r.key)).toEqual(["C", "A", "B"]);
    expect(sortTrackerRows(rs, "reporter", "desc").map((r) => r.key)).toEqual(["A", "C", "B"]);
  });

  it("treats creator as an alias of reporter", () => {
    const rs = [row({ key: "A", reporter: "Zed" }), row({ key: "C", reporter: "Amy" })];
    expect(sortTrackerRows(rs, "creator", "asc").map((r) => r.key)).toEqual(["C", "A"]);
  });
});

describe("people, excluded projects and excluded fields", () => {
  const rows = [
    row({ key: "A", reporter: "Rina", owner: "Alice" }),
    row({ key: "B", reporter: "Budi", owner: null, project: "PAY" }),
  ];
  const all = { ...base, tab: "all" as const };

  it("filters reporter / creator / owner (exact, substring and Unassigned)", () => {
    expect(applyTrackerFilters(rows, { ...all, reporter: "Rina" }, LABELS).map((r) => r.key)).toEqual(["A"]);
    expect(applyTrackerFilters(rows, { ...all, creator: "bud" }, LABELS).map((r) => r.key)).toEqual(["B"]);
    expect(applyTrackerFilters(rows, { ...all, owner: "Unassigned" }, LABELS).map((r) => r.key)).toEqual(["B"]);
  });

  it("offers the same names for reporter and creator", () => {
    const o = extractTrackerPeopleOptions(rows);
    expect(o.creators).toEqual(o.reporters);
    expect(o.reporters).toEqual(["Budi", "Rina"]);
    expect(o.owners).toEqual(["Alice"]);
  });

  it("hides excluded projects", () => {
    expect(applyTrackerFilters(rows, { ...all, excludeProjects: ["PAY"] }, LABELS).map((r) => r.key)).toEqual(["A"]);
  });

  it("ignores excluded fields on the Incomplete tab and returns nothing for an excluded missing-field filter", () => {
    const incomplete = row({ key: "X", severity: null });
    expect(applyTrackerFilters([incomplete], { ...base, tab: "missing_fields" }, LABELS)).toHaveLength(1);
    expect(applyTrackerFilters([incomplete], { ...base, tab: "missing_fields" }, LABELS, ["severity"])).toHaveLength(0);
    expect(applyTrackerFilters([incomplete], { ...all, missingField: "severity" }, LABELS, ["severity"])).toEqual([]);
  });

  it("parses stored excluded fields defensively", () => {
    expect(parseExcludedFields(["severity", "nope", "owner"])).toEqual(["severity", "owner"]);
    expect(parseExcludedFields("x")).toEqual([]);
  });
});

describe("description fields", () => {
  it("flags all three when empty, none when present", () => {
    expect(getMissingDescriptionFields("")).toEqual(["Expected Result", "Actual Result", "Steps to Reproduce"]);
    expect(
      getMissingDescriptionFields("Steps to reproduce: open cart. Expected result: ok. Actual result: 500")
    ).toEqual([]);
    expect(getMissingDescriptionFields("Actual: crash")).toEqual(["Expected Result", "Steps to Reproduce"]);
  });

  it("never flags rows while descriptions are not synced", () => {
    expect(missingDescriptionFieldsFor(row({ description: null }))).toEqual([]);
  });

  it("keeps Missing Description Fields validation OFF even when a description is synced", () => {
    expect(TRACKER_DESCRIPTION_SYNCED).toBe(false);
    // none of Expected / Actual / Steps present, yet nothing is flagged: showing text is not validating it
    const synced = row({ description: "Checkout is slow", descriptionState: "synced", descriptionLength: 16 });
    expect(missingDescriptionFieldsFor(synced)).toEqual([]);
    expect(missingDescriptionFieldsFor(row({ description: null, descriptionState: "empty" }))).toEqual([]);
  });

  it("does not let a synced description change which rows are missing fields or the tab counts", () => {
    const labels = { acLabels: [], nonAcLabels: [] };
    const base = row({});
    const withText = row({ description: "x", descriptionState: "synced", descriptionLength: 1 });
    expect(getMissingFields(withText, labels, [])).toEqual(getMissingFields(base, labels, []));
  });

  it("sorts the Description column by the preview text", () => {
    const rows = [
      row({ key: "A-1", description: "beta", descriptionState: "synced", descriptionLength: 4 }),
      row({ key: "A-2", description: "alpha", descriptionState: "synced", descriptionLength: 5 }),
    ];
    const sorted = sortTrackerRows(rows, "description", "asc", { acLabels: [], nonAcLabels: [] }, []);
    expect(sorted.map((r) => r.key)).toEqual(["A-2", "A-1"]);
  });
});

describe("params", () => {
  it("applies defaults and clamps bad input", () => {
    const p = parseTrackerParams(new URLSearchParams("tab=nope&year=abc&page=-2&page_size=9999"), 2026);
    expect(p).toMatchObject({ tab: "missing_fields", year: 2026, page: 1, pageSize: 100, issueType: null, sort: null, direction: null });
    expect(parseTrackerParams(new URLSearchParams("sort=bogus&direction=asc"), 2026)).toMatchObject({ sort: null, direction: null });
  });

  it("round-trips through the query string and keeps year=all distinct", () => {
    const p = parseTrackerParams(
      new URLSearchParams(
        "tab=all&year=all&project=CHK&exclude_projects=PAY,OMS&issue_type=bugs&q=x&reporter=Rina&owner=Alice&sort=reporter&direction=desc&page=3"
      ),
      2026
    );
    expect(p).toMatchObject({ excludeProjects: ["PAY", "OMS"], sort: "reporter", direction: "desc" });
    expect(p.year).toBe("all");
    expect(parseTrackerParams(new URLSearchParams(trackerParamsToQuery(p)), 2026)).toEqual(p);
  });
});

describe("trackerYears", () => {
  it("lists years newest first from the earliest year", () => {
    expect(trackerYears(2024, 2026)).toEqual([2026, 2025, 2024]);
    expect(trackerYears(null, 2026)).toEqual([2026]);
  });
});

describe("deleted issues", () => {
  const active = [row({ key: "CHK-1" }), row({ key: "CHK-2", project: "ORD" })];
  const gone = [
    row({ key: "CHK-9", assignee: "Ana", jiraDeletedAt: "2026-11-02T03:00:00.000Z", createdDate: "2026-02-01T00:00:00.000Z" }),
    row({ key: "ORD-7", project: "ORD", jiraDeletedAt: "2026-11-05T03:00:00.000Z", createdDate: "2026-04-01T00:00:00.000Z" }),
  ];

  it("counts the Deleted Issues tab from the deleted set and every other tab from the active set only", () => {
    const counts = trackerTabCounts(active, base, LABELS, [], gone);
    expect(counts.deleted).toBe(2);
    expect(counts.all).toBe(2); // the deleted issues are not in All Issues
    expect(trackerTabCounts(active, base, LABELS, []).deleted).toBe(0); // no deleted set given: nothing invented
  });

  it("applies the same filters to deleted issues (project, search)", () => {
    expect(applyTrackerFilters(gone, { ...base, tab: "deleted", project: "ORD" }, LABELS).map((r) => r.key)).toEqual(["ORD-7"]);
    expect(applyTrackerFilters(gone, { ...base, tab: "deleted", q: "chk-9" }, LABELS).map((r) => r.key)).toEqual(["CHK-9"]);
    expect(trackerTabCounts(active, { ...base, project: "ORD" }, LABELS, [], gone).deleted).toBe(1);
  });

  it("sorts by detection time and assignee, empties last", () => {
    expect(sortTrackerRows(gone, "deleted_at", "desc").map((r) => r.key)).toEqual(["ORD-7", "CHK-9"]);
    expect(sortTrackerRows(gone, "assignee", "asc").map((r) => r.key)).toEqual(["CHK-9", "ORD-7"]);
  });

  it("round-trips tab=deleted through the query string, and the default tab is unchanged", () => {
    const p = parseTrackerParams(new URLSearchParams("tab=deleted&year=2026"), 2026);
    expect(p.tab).toBe("deleted");
    expect(trackerParamsToQuery(p)).toContain("tab=deleted");
    expect(parseTrackerParams(new URLSearchParams(""), 2026).tab).toBe("missing_fields");
  });

  it("project chips follow the tab they are shown for", () => {
    expect(trackerProjectCounts(gone, base, LABELS, [], "deleted")).toEqual([{ project: "CHK", count: 1 }, { project: "ORD", count: 1 }]);
  });
});
