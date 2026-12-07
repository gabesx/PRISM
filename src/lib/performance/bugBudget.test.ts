import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGET, DEFAULT_PRIORITY_MULTIPLIERS, DEFAULT_SEVERITY_MULTIPLIERS, MAX_BUDGET, MAX_ROWS, calculateCost, mergeMultipliers, mergeProjectSources, multipliersToStored,
  parseMultipliers, parseProjectSettings, resolveBudget, resolveDisplayName, validateMultiplier,
} from "./bugBudget";

const multipliers = { priority: DEFAULT_PRIORITY_MULTIPLIERS as Record<string, number>, severity: DEFAULT_SEVERITY_MULTIPLIERS as Record<string, number> };

describe("defaults are Momus's, unchanged", () => {
  it("priority and severity weights and the default budget", () => {
    expect(DEFAULT_PRIORITY_MULTIPLIERS).toEqual({ highest: 2, high: 0.75, medium: 0.5, low: 0.25, lowest: 0.1 });
    expect(DEFAULT_SEVERITY_MULTIPLIERS).toEqual({ critical: 75, major: 50, moderate: 5, minor: 2.5, low: 1 });
    expect(DEFAULT_BUDGET).toBe(100);
  });
});

describe("calculateCost (Momus BB-CALC-01 reference cases)", () => {
  it("returns 150 for Highest + Critical and 1.25 for Medium + Minor", () => {
    expect(calculateCost("Highest", "Critical", multipliers)).toBe(150);
    expect(calculateCost("Medium", "Minor", multipliers)).toBe(1.25);
  });
  it("falls back to multiplier 1 for null/unknown priority or severity", () => {
    expect(calculateCost(null, "Critical", multipliers)).toBe(75);
    expect(calculateCost("Highest", null, multipliers)).toBe(2);
    expect(calculateCost("Nope", "Critical", multipliers)).toBe(75);
    expect(calculateCost(null, null, multipliers)).toBe(1);
    expect(calculateCost(undefined, undefined, multipliers)).toBe(1);
  });
  it("is case-insensitive on priority and severity", () => {
    expect(calculateCost("highest", "critical", multipliers)).toBe(150);
    expect(calculateCost("HIGHEST", "CRITICAL", multipliers)).toBe(150);
  });
  it("covers the priority names Performance actually has: Critical and Normal are not Momus priorities, so they count as 1", () => {
    expect(calculateCost("Critical", "Major", multipliers)).toBe(50);
    expect(calculateCost("Normal", "Major", multipliers)).toBe(50);
  });
  it("uses CHANGED weights (the settings are what the formula reads)", () => {
    expect(calculateCost("Highest", "Critical", { priority: { ...multipliers.priority, highest: 3 }, severity: multipliers.severity })).toBe(225);
  });
});

describe("display name and budget lookup (Momus rules)", () => {
  const mappings = { AL: "SWAT", OPUS: "Operation Upstream" };
  const budgets = { SWAT: 100, "Operation Upstream": 150 };
  it("display name is the mapping, else the key itself; budget is an exact match on it, else 100", () => {
    expect(resolveDisplayName("AL", mappings)).toBe("SWAT");
    expect(resolveDisplayName("ZZ", mappings)).toBe("ZZ");
    expect(resolveBudget("Operation Upstream", budgets)).toBe(150);
    expect(resolveBudget("operation upstream", budgets)).toBe(100); // exact match, as in Momus
    expect(resolveBudget("Nobody", budgets)).toBe(100);
    expect(resolveBudget("Nobody", budgets, 42)).toBe(42);
  });
  it("several Jira keys can share one team name", () => {
    const shared = { OPUS: "Operations", OD: "Operations", AO: "Operations" };
    expect(["OPUS", "OD", "AO"].map((k) => resolveDisplayName(k, shared))).toEqual(["Operations", "Operations", "Operations"]);
  });
});

describe("multiplier validation (bounds 0.1 .. 1000, Momus wording)", () => {
  it("accepts the boundaries and everything between", () => {
    for (const v of [0.1, 0.25, 1, 75, 1000, "2.5", "0.1"]) expect(() => validateMultiplier("x", v)).not.toThrow();
  });
  it("rejects below, above, non-numeric, missing and non-finite values", () => {
    for (const v of [0.09, 0, -1, 1000.1, 5000, "abc", "", null, undefined, NaN, Infinity]) {
      expect(() => validateMultiplier("priority_high", v), String(v)).toThrow("Invalid value for priority_high: must be between 0.1 and 1000");
    }
  });
  it("parseMultipliers needs all ten values and throws on the first bad one", () => {
    const ok = { priority_highest: 2, priority_high: 0.75, priority_medium: 0.5, priority_low: 0.25, priority_lowest: 0.1, severity_critical: 75, severity_major: 50, severity_moderate: 5, severity_minor: 2.5, severity_low: 1 };
    expect(parseMultipliers(ok)).toEqual(ok);
    expect(() => parseMultipliers({ ...ok, severity_minor: 0 })).toThrow(/severity_minor/);
    const { severity_low, ...missing } = ok;
    void severity_low;
    expect(() => parseMultipliers(missing)).toThrow(/severity_low/);
  });
  it("stores priority and severity separately, and merges partial or corrupt stored values over the defaults", () => {
    const stored = multipliersToStored(parseMultipliers({ priority_highest: 3, priority_high: 1, priority_medium: 1, priority_low: 1, priority_lowest: 1, severity_critical: 9, severity_major: 9, severity_moderate: 9, severity_minor: 9, severity_low: 9 }));
    expect(stored.priority.highest).toBe(3);
    expect(stored.severity.critical).toBe(9);
    expect(mergeMultipliers(DEFAULT_PRIORITY_MULTIPLIERS, { highest: 5, bogus: 7, low: "x" })).toEqual({ ...DEFAULT_PRIORITY_MULTIPLIERS, highest: 5 });
    expect(mergeMultipliers(DEFAULT_PRIORITY_MULTIPLIERS, null)).toEqual(DEFAULT_PRIORITY_MULTIPLIERS);
    expect(mergeMultipliers(DEFAULT_SEVERITY_MULTIPLIERS, [1, 2])).toEqual(DEFAULT_SEVERITY_MULTIPLIERS);
  });
});

const body = (budgets: [unknown, unknown][], mappings: [unknown, unknown][]) => ({
  budget_data: { projects: budgets.map((b) => b[0]), amounts: budgets.map((b) => b[1]) },
  mapping_data: { jira_projects: mappings.map((m) => m[0]), display_names: mappings.map((m) => m[1]) },
});
const errorsOf = (b: ReturnType<typeof body>) => {
  const r = parseProjectSettings(b);
  return r.ok ? [] : r.errors;
};

describe("parseProjectSettings: valid input", () => {
  it("returns the stored shapes (name -> amount, KEY -> name), trimming and upper-casing Jira keys", () => {
    const r = parseProjectSettings(body([[" SWAT ", 100], ["Operation Upstream", "150"]], [[" al ", " SWAT "], ["opus", "Operation Upstream"]]));
    expect(r).toMatchObject({ ok: true, budgets: { SWAT: 100, "Operation Upstream": 150 }, mappings: { AL: "SWAT", OPUS: "Operation Upstream" }, warnings: [] });
  });
  it("accepts the payload as JSON strings, as Momus does", () => {
    const b = body([["SWAT", 1]], [["AL", "SWAT"]]);
    expect(parseProjectSettings({ budget_data: JSON.stringify(b.budget_data), mapping_data: JSON.stringify(b.mapping_data) }).ok).toBe(true);
  });
  it("accepts an empty configuration (clearing everything is allowed)", () => {
    expect(parseProjectSettings(body([], []))).toMatchObject({ ok: true, budgets: {}, mappings: {}, warnings: [] });
  });
  it("amount boundaries: 0 and the maximum are valid", () => {
    expect(parseProjectSettings(body([["A", 0], ["B", MAX_BUDGET]], [])).ok).toBe(true);
  });
  it("several Jira keys may share one team name (Momus's data does)", () => {
    const r = parseProjectSettings(body([["Operations", 100]], [["AO", "Operations"], ["OD", "Operations"], ["OPK", "Operations"]]));
    expect(r).toMatchObject({ ok: true, mappings: { AO: "Operations", OD: "Operations", OPK: "Operations" }, warnings: [] });
  });
});

describe("parseProjectSettings: rejected input (stricter than Momus, approved)", () => {
  it("missing or malformed payload parts", () => {
    expect(parseProjectSettings({})).toMatchObject({ ok: false });
    expect(errorsOf({ budget_data: { projects: ["A"] }, mapping_data: { jira_projects: [], display_names: [] } } as never)[0]).toMatch(/budget_data/);
    expect(errorsOf({ budget_data: { projects: [], amounts: [] }, mapping_data: { jira_projects: [] } } as never)[0]).toMatch(/mapping_data/);
    expect(parseProjectSettings({ budget_data: "not json", mapping_data: "{}" })).toMatchObject({ ok: false });
  });
  it("parallel lists of different length", () => {
    expect(errorsOf({ budget_data: { projects: ["A", "B"], amounts: [1] }, mapping_data: { jira_projects: [], display_names: [] } })[0]).toMatch(/name and an amount/);
    expect(errorsOf({ budget_data: { projects: [], amounts: [] }, mapping_data: { jira_projects: ["AL"], display_names: [] } })[0]).toMatch(/Jira key and a display name/);
  });
  it("blank budget name, mapping key or display name (Momus saved a stray blank mapping)", () => {
    expect(errorsOf(body([["", 1]], []))[0]).toMatch(/Budget 1: the name is required/);
    expect(errorsOf(body([["   ", 1]], []))[0]).toMatch(/name is required/);
    expect(errorsOf(body([], [["", ""]]))[0]).toMatch(/Mapping 1: the Jira key is required/);
    expect(errorsOf(body([], [["AL", ""]]))[0]).toMatch(/Mapping 1 \(AL\): the display name is required/);
    expect(errorsOf(body([[null, 1]], []))[0]).toMatch(/name is required/);
  });
  it("duplicate budget names (ignoring case) and duplicate Jira keys: a Jira project maps to ONE team", () => {
    expect(errorsOf(body([["SWAT", 1], ["swat", 2]], []))[0]).toMatch(/"swat" is a duplicate of "SWAT"/);
    expect(errorsOf(body([], [["AL", "SWAT"], ["al", "Operations"]]))[0]).toMatch(/AL is mapped more than once/);
  });
  it("non-finite, non-numeric and negative amounts; amounts over the maximum", () => {
    for (const bad of [NaN, Infinity, "abc", "", null, undefined, -1, -0.01, MAX_BUDGET + 1]) {
      expect(errorsOf(body([["A", bad]], [])).length, String(bad)).toBe(1);
    }
  });
  it("invalid Jira key formats and over-long names", () => {
    for (const k of ["1AB", "A B", "A-B", "a$", "A".repeat(21)]) expect(errorsOf(body([], [[k, "X"]]))[0], k).toMatch(/not a Jira project key/);
    expect(errorsOf(body([["x".repeat(101), 1]], []))[0]).toMatch(/longer than 100/);
    expect(errorsOf(body([], [["AL", "x".repeat(101)]]))[0]).toMatch(/longer than 100/);
  });
  it("too many rows", () => {
    const many = Array.from({ length: MAX_ROWS + 1 }, (_, i) => [`N${i}`, 1] as [string, number]);
    expect(errorsOf(body(many, []))[0]).toMatch(/At most 500/);
  });
  it("reports every problem, not just the first", () => {
    expect(errorsOf(body([["", 1], ["B", -5]], [["", "X"]])).length).toBe(3);
  });
});

describe("parseProjectSettings: warnings make Momus's silent default-budget fallback visible", () => {
  it("a mapping to a name with no budget, and a budget no mapping uses (the live Momus data has four of each)", () => {
    // the real Momus configuration (non-secret), minus its stray blank mapping
    const r = parseProjectSettings(
      body(
        [["SWAT", 100], ["Finance", 100], ["Operations", 100], ["Operation Upstream", 150], ["Operation Downstream", 100], ["Commercial Growth & Payment", 200], ["Commercial Shopping Experience", 100], ["Tribe Operation Upstream - WMS", 100]],
        [["AL", "SWAT"], ["AO", "Operations"], ["OD", "Operation Downstream"], ["CSE", "Shopping Experience"], ["FIN", "Operation Finance"], ["OPK", "WMS"], ["OPUS", "Operation Upstream"], ["GROWPAY", "PAYMENT & GROWTH"]]
      )
    );
    expect(r.ok).toBe(true);
    const w = r.ok ? r.warnings : [];
    expect(w.filter((x) => x.includes("has no budget"))).toHaveLength(4);
    expect(w.filter((x) => x.includes("not used by any"))).toHaveLength(4);
    expect(w).toContain('CSE maps to "Shopping Experience", which has no budget, so the default budget of 100 applies.');
    expect(w).toContain('The budget "Commercial Growth & Payment" is not used by any Jira project mapping.');
  });
});

describe("mergeProjectSources", () => {
  it("unions Jira with synced projects, Jira's name wins, sorted by key, blanks dropped", () => {
    const merged = mergeProjectSources(
      [{ key: "OD", name: "Operation Downstream" }, { key: "AL", name: "Allofresh Logistics" }, { key: "", name: "x" }],
      [{ key: "al", name: "old name" }, { key: "ZZ", name: "Synced only" }, { key: "QQ", name: "" }]
    );
    expect(merged).toEqual([{ key: "AL", name: "Allofresh Logistics" }, { key: "OD", name: "Operation Downstream" }, { key: "QQ", name: "QQ" }, { key: "ZZ", name: "Synced only" }]);
  });
});
