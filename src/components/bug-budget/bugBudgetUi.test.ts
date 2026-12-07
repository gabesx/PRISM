import { describe, expect, it } from "vitest";
import { COLUMN_DEFS, SORTABLE_COLUMN_FIELDS, countActiveFilters, defaultVisibleColumns, fmtNum, formatDay, interpolateM01, parseDashboardQuery, toQueryString } from "./bugBudgetUi";
import { ALLOWED_SORTS } from "@/lib/performance/bugBudgetDomain";

describe("URL state", () => {
  it("round-trips known keys only, drops empty values, and ignores everything else", () => {
    const state = parseDashboardQuery(new URLSearchParams("project=AL&year=2026&page=2&evil=1&q=&sort=created_date"));
    expect(state).toEqual({ project: "AL", year: "2026", page: "2", sort: "created_date" });
    expect(toQueryString(state)).toBe("?project=AL&year=2026&page=2&sort=created_date");
    expect(toQueryString({})).toBe("");
  });
  it("Filters (N) counts filters but not paging or sorting", () => {
    expect(countActiveFilters({ project: "AL", status: "Done", page: "3", per_page: "50", sort: "project", direction: "asc" })).toBe(2);
    expect(countActiveFilters({})).toBe(0);
  });
  it("the scope banner message is Momus's M01", () => {
    expect(interpolateM01(12, 340)).toBe("Metrics reflect your current filters — 12 of 340 records in database");
  });
});

describe("columns", () => {
  it("the same columns as Momus; Key is required; the optional ones start hidden", () => {
    expect(COLUMN_DEFS.map((c) => c.id)).toEqual(["key", "project", "summary", "status", "priority", "severity", "assignee", "tested_by", "reporter", "created", "age", "issue_type", "closed", "complete_date", "resolution_date"]);
    const vis = defaultVisibleColumns();
    expect(vis.key).toBe(true);
    expect([vis.issue_type, vis.closed, vis.complete_date, vis.resolution_date]).toEqual([false, false, false, false]);
    expect(vis.age).toBe(true);
  });
  it("every sortable column sorts by a field the server allows", () => {
    for (const field of Object.values(SORTABLE_COLUMN_FIELDS)) expect(ALLOWED_SORTS.has(field!), field).toBe(true);
  });
});

describe("formatting", () => {
  it("costs show at most two decimals; dates use the Jakarta day", () => {
    expect(fmtNum(301.25)).toBe("301.25");
    expect(fmtNum(0.1 + 0.2)).toBe("0.3");
    expect(fmtNum(100)).toBe("100");
    expect(formatDay("2025-12-31T18:00:00Z")).toBe("Jan 1, 2026");
    expect(formatDay(null)).toBe("—");
  });
});
