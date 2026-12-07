import { describe, expect, it } from "vitest";
import { ALL, NONE, NO_FILTERS, facetsOf, filterDocs, filtersActive, groupDocs, parseYear, type ListDoc } from "./testReportList";

const doc = (id: number, projectKey: string, release: string, squad: string, year: number | null): ListDoc => ({ id, projectKey, release, squad, year, updatedAt: "2026-01-01T00:00:00Z" });
const docs = [
  doc(1, "ABC", "Release 1", "CSE", 2026),
  doc(2, "ABC", "Release 2", "Upstream", 2025),
  doc(3, "XYZ", "Checkout v3", "CSE", 2025),
  doc(4, "", "Old report", "", null),
];
const ids = (list: ListDoc[]) => list.map((d) => d.id);

describe("filterDocs", () => {
  it("returns everything with no filters", () => {
    expect(ids(filterDocs(docs, NO_FILTERS))).toEqual([1, 2, 3, 4]);
    expect(filtersActive(NO_FILTERS)).toBe(false);
  });

  it("filters by year, squad and project, and combines them with AND", () => {
    expect(ids(filterDocs(docs, { ...NO_FILTERS, year: "2025" }))).toEqual([2, 3]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, squad: "CSE" }))).toEqual([1, 3]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, project: "ABC" }))).toEqual([1, 2]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, year: "2025", squad: "CSE" }))).toEqual([3]);
    expect(filtersActive({ ...NO_FILTERS, year: "2025" })).toBe(true);
  });

  it("can pick the documents that have no year, no squad or no project", () => {
    expect(ids(filterDocs(docs, { ...NO_FILTERS, year: NONE }))).toEqual([4]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, squad: NONE }))).toEqual([4]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, project: NONE }))).toEqual([4]);
  });

  it("searches every word in any order and any case across key, release, squad and year", () => {
    expect(ids(filterDocs(docs, { ...NO_FILTERS, q: "checkout" }))).toEqual([3]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, q: "2025 cse" }))).toEqual([3]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, q: "  RELEASE   abc " }))).toEqual([1, 2]);
    expect(ids(filterDocs(docs, { ...NO_FILTERS, q: "nothing here" }))).toEqual([]);
  });

  it("combines search with filters", () => {
    expect(ids(filterDocs(docs, { ...NO_FILTERS, q: "release", year: "2026" }))).toEqual([1]);
  });
});

describe("groupDocs", () => {
  it("groups by project, A to Z, with the no-project folder last", () => {
    expect(groupDocs(docs, "project").map((f) => [f.label, ids(f.docs)])).toEqual([
      ["ABC", [1, 2]],
      ["XYZ", [3]],
      ["No project", [4]],
    ]);
  });

  it("groups by year, newest first, no-year last", () => {
    expect(groupDocs(docs, "year").map((f) => f.label)).toEqual(["2026", "2025", "No year"]);
  });

  it("groups by squad, A to Z, no-squad last", () => {
    expect(groupDocs(docs, "squad").map((f) => [f.label, ids(f.docs)])).toEqual([
      ["CSE", [1, 3]],
      ["Upstream", [2]],
      ["No squad", [4]],
    ]);
  });

  it("is empty for no documents", () => {
    expect(groupDocs([], "year")).toEqual([]);
  });
});

describe("facetsOf", () => {
  it("lists only values that exist, sorted, and flags the none option", () => {
    expect(facetsOf(docs)).toEqual({
      years: [2026, 2025],
      squads: ["CSE", "Upstream"],
      projects: ["ABC", "XYZ"],
      hasNoYear: true,
      hasNoSquad: true,
      hasNoProject: true,
    });
    expect(facetsOf([docs[0]])).toMatchObject({ hasNoYear: false, hasNoSquad: false, hasNoProject: false });
  });
});

describe("parseYear", () => {
  it("accepts a whole year in range, as a number or four digits, and blank as none", () => {
    expect(parseYear(2026)).toBe(2026);
    expect(parseYear(" 2026 ")).toBe(2026);
    expect(parseYear("")).toBeNull();
    expect(parseYear(null)).toBeNull();
    expect(parseYear(undefined)).toBeNull();
  });

  it("rejects fractions, out of range, junk and short or long text", () => {
    for (const bad of [2026.5, 1999, 2101, "26", "20266", "abc", true, {}]) expect(parseYear(bad)).toBeUndefined();
  });

  it("exposes the ALL sentinel as empty", () => {
    expect(ALL).toBe("");
  });
});
