import { describe, expect, it } from "vitest";
import { emptyMappings, mapped, mappingGaps, validateMappingValue } from "./mappings";
import { can, grantName } from "./access";
import { coverageOf, usable } from "./coverage";
import { canSeeIssue } from "./scope";
import { ratio } from "./types";

describe("ratios", () => {
  it("are numbers only with known inputs and a positive denominator", () => {
    expect(ratio(3, 4, "x")).toEqual({ status: "ok", value: 0.75 });
    expect(ratio(0, 0, "x").status).toBe("unknown"); // nothing planned is not 100%, nor 0%
    expect(ratio(null, 4, "x").status).toBe("unknown");
    expect(ratio(2, null, "x").status).toBe("unknown");
  });
});

describe("mappings", () => {
  it("matches nothing until an administrator maps a name", () => {
    const m = emptyMappings();
    expect(mapped(m, "defect_type", "Bug")).toBe(false);
    m.defect_type.push("Bug");
    expect(mapped(m, "defect_type", " bug ")).toBe(true);
    expect(mapped(m, "defect_type", "Story")).toBe(false);
  });
  it("names what is missing", () => {
    const g = mappingGaps(emptyMappings());
    expect(g.requirements).toMatch(/requirement/);
    expect(g.tests).toMatch(/test execution/);
    expect(g.escapes).toMatch(/incident/);
    const m = emptyMappings();
    m.requirement_type.push("Story"); m.test_execution_type.push("Test Execution"); m.link_tests.push("Test");
    expect(mappingGaps(m).requirements).toBeNull();
    expect(mappingGaps(m).tests).toBeNull();
  });
  it("validates kind and value", () => {
    expect(validateMappingValue("defect_type", "Bug").ok).toBe(true);
    expect(validateMappingValue("nope", "Bug").ok).toBe(false);
    expect(validateMappingValue("defect_type", "  ").ok).toBe(false);
    expect(validateMappingValue("defect_type", "a\u0001b").ok).toBe(false);
  });
});

describe("capabilities", () => {
  const u = (role: string) => ({ role, extraPermissions: "" }) as never;
  it("follows the role table", () => {
    expect(can(u("admin"), "quality.configure")).toBe(true);
    expect(can(u("manager"), "quality.configure")).toBe(false);
    expect(can(u("manager"), "quality.classify")).toBe(true);
    expect(can(u("supervisor"), "quality.view_evidence")).toBe(false);
    expect(can(u("user"), "quality.view")).toBe(false);
    expect(grantName("quality.ingest")).toBe("quality_ingest");
  });
});

describe("coverage and scope helpers", () => {
  it("test results are always unavailable; no row is none", () => {
    expect(coverageOf(undefined, "test_results").status).toBe("unavailable");
    expect(coverageOf(undefined, "defects").status).toBe("none");
    expect(usable(coverageOf(undefined, "defects"))).toBe("none");
  });
  it("an unassigned issue is invisible to a restricted viewer", () => {
    const restricted = { jira: { allowed: [1, 2] }, restricted: true, reportsVisible: false };
    expect(canSeeIssue(restricted, 1)).toBe(true);
    expect(canSeeIssue(restricted, 9)).toBe(false);
    expect(canSeeIssue(restricted, null)).toBe(false);
    expect(canSeeIssue({ jira: { allowed: null }, restricted: false, reportsVisible: true }, null)).toBe(true);
  });
});
