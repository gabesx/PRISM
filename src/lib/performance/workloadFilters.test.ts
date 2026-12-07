import { describe, expect, it } from "vitest";
import { apiParams, parsePeople, parseProjects, withFilterParams } from "./workloadFilters";

const BASE = "https://performance.example/performance/workload-analysis?tab=projects&year=2026";
const f = (over = {}) => ({ tribe: "", squad: "", year: 2026, people: [], projects: [], ...over });

describe("URL query parameters of the Projects tab", () => {
  it("keeps tab=projects&year=2026 exactly when nothing is filtered", () => {
    const u = withFilterParams(new URL(BASE), f());
    expect(u.search).toBe("?tab=projects&year=2026");
  });
  it("adds the filters and keeps every parameter it does not own", () => {
    const u = withFilterParams(new URL(`${BASE}&view=full&x=1`), f({ tribe: "Commerce", squad: "Checkout", people: [12, 40], projects: ["Epic A", "B, C"] }));
    expect(u.searchParams.get("tab")).toBe("projects");
    expect(u.searchParams.get("view")).toBe("full");
    expect(u.searchParams.get("x")).toBe("1");
    expect(u.searchParams.get("tribe")).toBe("Commerce");
    expect(u.searchParams.get("squad")).toBe("Checkout");
    expect(u.searchParams.get("engineer")).toBe("12,40");
    expect(u.searchParams.getAll("project")).toEqual(["Epic A", "B, C"]);
  });
  it("changing the year rewrites only the year", () => {
    expect(withFilterParams(new URL(BASE), f({ year: 2025 })).search).toBe("?tab=projects&year=2025");
  });
  it("clearing the filters removes their parameters (the overall view's address)", () => {
    const filtered = withFilterParams(new URL(BASE), f({ tribe: "T", squad: "S", people: [1], projects: ["P"] }));
    expect(withFilterParams(filtered, f()).search).toBe("?tab=projects&year=2026");
  });
  it("round-trips through parse", () => {
    const u = withFilterParams(new URL(BASE), f({ people: [3, 1], projects: ["A&B", "C=D"] }));
    expect(parsePeople(u.searchParams.get("engineer"))).toEqual([3, 1]);
    expect(parseProjects(u.searchParams.getAll("project"))).toEqual(["A&B", "C=D"]);
  });
});

describe("parsing is defensive", () => {
  it("people: positive integers only, no duplicates", () => {
    expect(parsePeople("1,2,2, 3 ,abc,-4,0,1.5,")).toEqual([1, 2, 3]);
    expect(parsePeople(["5", "6,7"])).toEqual([5, 6, 7]);
    expect(parsePeople(undefined)).toEqual([]);
    expect(parsePeople("")).toEqual([]);
    expect(parsePeople(Array.from({ length: 500 }, (_, i) => String(i + 1)).join(",")).length).toBe(200);
  });
  it("projects: trimmed, non-empty, no duplicates", () => {
    expect(parseProjects([" A ", "", "A", "B"])).toEqual(["A", "B"]);
    expect(parseProjects("Solo")).toEqual(["Solo"]);
    expect(parseProjects(undefined)).toEqual([]);
  });
});

describe("what goes to the API", () => {
  it("sends the engineer filter, not the project filter (that one narrows the numerator in the page, with no new request)", () => {
    expect(apiParams({ tribe: "T", squad: "S", year: 2026, people: [1, 2] }).toString()).toBe("year=2026&tribe=T&squad=S&engineer=1%2C2");
    expect(apiParams({ tribe: "", squad: "", year: 2026, people: [] }).toString()).toBe("year=2026");
  });
});
