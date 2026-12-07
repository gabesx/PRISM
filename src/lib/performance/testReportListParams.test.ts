import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARAMS,
  releaseVersion,
  reviewStatusOf,
  NONE,
  fromSearchParams,
  listFiltersActive,
  pageWindow,
  parseListParams,
  toSearchParams,
  withFilters,
  withSize,
  withSort,
} from "./testReportListParams";

describe("parseListParams", () => {
  it("returns the defaults for an empty URL", () => {
    expect(parseListParams({})).toEqual(DEFAULT_PARAMS);
  });

  it("reads every parameter, normalising project keys and repeated values", () => {
    const p = parseListParams({ q: "  checkout  ", project: ["cse", "xyz", "cse"], squad: "Upstream", year: "2026", status: ["Draft", "Rejected"], released: ["released", "not_released"], sort: "project", dir: "desc", page: "3", size: "100", view: "grid", hide: "year,status,released" });
    expect(p).toEqual({ q: "checkout", projects: ["CSE", "XYZ"], squad: "Upstream", year: "2026", statuses: ["Draft", "Rejected"], released: ["released", "not_released"], sort: "project", dir: "desc", page: 3, size: 100, view: "grid", hide: ["year", "status", "released"] });
  });

  it("accepts the none value for project and year", () => {
    const p = parseListParams({ project: NONE, year: NONE });
    expect(p).toMatchObject({ projects: [NONE], year: NONE });
  });

  it("falls back instead of failing on malformed or hostile values", () => {
    const p = parseListParams({ project: ["a b; drop table", "1X"], year: "20x6", status: ["Pass", "Archived"], released: ["shipped", "RELEASED", ""], sort: "password", dir: "sideways", page: "-4", size: "1000", view: "cards", hide: ["title", "actions", "nope"] });
    expect(p).toMatchObject({ projects: [], year: "", statuses: [], released: [], sort: "updated", dir: "desc", page: 1, size: 50, view: "list", hide: [] });
    expect(parseListParams({ page: "2.5" }).page).toBe(1);
    expect(parseListParams({ page: "abc" }).page).toBe(1);
  });

  it("caps the search text and the number of projects", () => {
    expect(parseListParams({ q: "x".repeat(500) }).q).toHaveLength(80);
    const many = Array.from({ length: 40 }, (_, i) => `AB${i}`);
    expect(parseListParams({ project: many }).projects).toHaveLength(20);
  });

  it("sorts text columns A to Z and the date newest first when no direction is given", () => {
    expect(parseListParams({ sort: "squad" }).dir).toBe("asc");
    expect(parseListParams({ sort: "updated" }).dir).toBe("desc");
  });
});

describe("toSearchParams / fromSearchParams", () => {
  it("round-trips, and leaves defaults out of the address", () => {
    expect(toSearchParams(DEFAULT_PARAMS).toString()).toBe("");
    const p = parseListParams({ q: "a b", project: ["CSE", "XYZ"], squad: "Upstream", year: "2025", status: ["In Review"], released: ["scheduled"], sort: "released", dir: "desc", page: "2", size: "25", view: "grid", hide: "release" });
    expect(fromSearchParams(toSearchParams(p))).toEqual(p);
  });

  it("keeps a non-default sort direction", () => {
    expect(toSearchParams(parseListParams({ sort: "updated", dir: "asc" })).toString()).toContain("dir=asc");
    expect(fromSearchParams(new URLSearchParams("sort=title&dir=desc")).dir).toBe("desc");
  });
});

describe("state changes", () => {
  const base = parseListParams({ page: "4", sort: "year", dir: "desc" });

  it("resets to page 1 when filters, search or page size change", () => {
    expect(withFilters(base, { q: "x" }).page).toBe(1);
    expect(withFilters(base, { squad: "CSE" })).toMatchObject({ page: 1, squad: "CSE", sort: "year" });
    expect(withFilters(base, { released: ["released"] })).toMatchObject({ page: 1, released: ["released"] });
    expect(withSize(base, 25)).toMatchObject({ page: 1, size: 25 });
  });

  it("toggles direction on the same column and starts a new column ascending (date: newest first)", () => {
    expect(withSort(base, "year")).toMatchObject({ sort: "year", dir: "asc", page: 1 });
    expect(withSort(base, "squad")).toMatchObject({ sort: "squad", dir: "asc" });
    expect(withSort(base, "updated")).toMatchObject({ sort: "updated", dir: "desc" });
  });

  it("knows when filters are active, ignoring sort and paging", () => {
    expect(listFiltersActive(DEFAULT_PARAMS)).toBe(false);
    expect(listFiltersActive({ ...DEFAULT_PARAMS, page: 3, sort: "year" })).toBe(false);
    expect(listFiltersActive({ ...DEFAULT_PARAMS, statuses: ["Draft"] })).toBe(true);
    expect(listFiltersActive({ ...DEFAULT_PARAMS, released: ["released"] })).toBe(true);
    expect(listFiltersActive({ ...DEFAULT_PARAMS, view: "grid", hide: ["year"] })).toBe(false);
  });
});

describe("pageWindow", () => {
  it("lists every page when there are few", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("shows the first five pages near the start and the last five near the end, as in the reference", () => {
    expect(pageWindow(1, 25)).toEqual([1, 2, 3, 4, 5, null, 25]);
    expect(pageWindow(4, 25)).toEqual([1, 2, 3, 4, 5, null, 25]);
    expect(pageWindow(22, 25)).toEqual([1, null, 21, 22, 23, 24, 25]);
    expect(pageWindow(25, 25)).toEqual([1, null, 21, 22, 23, 24, 25]);
  });

  it("windows around the current page in the middle", () => {
    expect(pageWindow(12, 25)).toEqual([1, null, 11, 12, 13, null, 25]);
    expect(pageWindow(5, 25)).toEqual([1, null, 4, 5, 6, null, 25]);
  });

  it("always includes the current page and never repeats a number", () => {
    for (const pages of [8, 9, 25, 120]) {
      for (let page = 1; page <= pages; page++) {
        const w = pageWindow(page, pages).filter((n): n is number => n !== null);
        expect(w).toContain(page);
        expect(new Set(w).size).toBe(w.length);
        expect(w).toEqual([...w].sort((x, y) => x - y));
      }
    }
  });

});

describe("reviewStatusOf", () => {
  it("is Draft with no approvers, Rejected if anyone rejected, In Review while anyone is pending, else Approved", () => {
    expect(reviewStatusOf([])).toBe("Draft");
    expect(reviewStatusOf(["Approved", "Pending"])).toBe("In Review");
    expect(reviewStatusOf(["Pending", "Rejected", "Approved"])).toBe("Rejected");
    expect(reviewStatusOf(["Approved", "Approved with conditions"])).toBe("Approved");
    expect(reviewStatusOf(["Approved with conditions"])).toBe("Approved");
  });
});

describe("releaseVersion", () => {
  it("takes the last number in the title, with its decimals", () => {
    expect(releaseVersion("DUMMY Sample Release 1.0")).toBe("1.0");
    expect(releaseVersion("Payment Service Release 1.2")).toBe("1.2");
    expect(releaseVersion("R10 v2.3.1")).toBe("2.3.1");
    expect(releaseVersion("Sprint 45")).toBe("45");
    expect(releaseVersion("Checkout")).toBe("");
    expect(releaseVersion("")).toBe("");
  });
});
