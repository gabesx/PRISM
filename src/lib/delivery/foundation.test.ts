import { describe, expect, it } from "vitest";
import { classifyEnvironment, parseEnvironmentConfig } from "./environments";
import { hoursBetween, median, percentile } from "./types";
import { can, grantName } from "./access";
import { fullyVisibleSquads, showAuthor, canSeeRepo, repoWhere } from "./scope";

describe("environment classification", () => {
  it("is Unknown unless the name is configured", () => {
    expect(classifyEnvironment("production", { production: [], nonProduction: [] })).toBe("unknown");
    expect(classifyEnvironment(" Prod ", { production: ["prod"], nonProduction: ["staging"] })).toBe("production");
    expect(classifyEnvironment("STAGING", { production: ["prod"], nonProduction: ["staging"] })).toBe("non_production");
    expect(classifyEnvironment("preview", { production: ["prod"], nonProduction: ["staging"] })).toBe("unknown");
  });
  it("rejects a name listed on both sides, bad shapes and control characters", () => {
    expect(parseEnvironmentConfig({ production: ["a"], nonProduction: ["A"] }).ok).toBe(false);
    expect(parseEnvironmentConfig([]).ok).toBe(false);
    expect(parseEnvironmentConfig({ production: ["a\u0001"] }).ok).toBe(false);
    expect(parseEnvironmentConfig({ production: ["Prod", "prod"] })).toEqual({ ok: true, config: { production: ["prod"], nonProduction: [] } });
  });
});

describe("duration and statistics helpers", () => {
  it("never returns a negative or invented duration", () => {
    expect(hoursBetween(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T03:00:00Z"))).toBe(3);
    expect(hoursBetween(new Date("2026-01-02T00:00:00Z"), new Date("2026-01-01T00:00:00Z"))).toBeNull();
    expect(hoursBetween(null, new Date())).toBeNull();
  });
  it("median and percentile handle empty and even lists", () => {
    expect(median([])).toBeNull();
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(percentile([], 90)).toBeNull();
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
  });
});

describe("capabilities", () => {
  const u = (role: string, extra = "") => ({ role, extraPermissions: extra }) as never;
  it("follows the role table and still needs access_performance", () => {
    expect(can(u("admin"), "delivery.configure")).toBe(true);
    expect(can(u("manager"), "delivery.configure")).toBe(false);
    expect(can(u("manager"), "delivery.view_evidence")).toBe(true);
    expect(can(u("supervisor"), "delivery.view_evidence")).toBe(false);
    expect(can(u("user"), "delivery.view")).toBe(false);
  });
  it("allows a per-user grant", () => {
    expect(grantName("delivery.ingest")).toBe("delivery_ingest");
  });
});

describe("repository scope", () => {
  it("shows a squad only when every member is visible and the group is large enough", () => {
    const m = new Map([["A", [1, 2, 3]], ["B", [4, 5, 6]], ["C", [7, 8]]]);
    expect(fullyVisibleSquads(m, [1, 2, 3, 4, 5, 7, 8])).toEqual(["A"]);
  });
  it("applies the repository filter and author masking", () => {
    const restricted = { restricted: true, repositoryIds: [3], squads: ["A"], visibleAuthors: new Set(["ana"]) };
    const open = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
    expect(repoWhere(restricted)).toEqual({ repositoryId: { in: [3] } });
    expect(repoWhere(open)).toEqual({});
    expect(canSeeRepo(restricted, 4)).toBe(false);
    expect(canSeeRepo({ ...restricted, repositoryIds: [] }, 3)).toBe(false);
    expect(showAuthor(restricted, "Ana")).toBe("Ana");
    expect(showAuthor(restricted, "bob")).toBeNull();
    expect(showAuthor(open, "bob")).toBe("bob");
  });
});

import { coverageSupports } from "./coverage";
describe("coverage claims", () => {
  const range = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
  const cov = (over: object) => ({ dataset: "deployments" as const, status: "complete" as const, coveredFrom: new Date("2025-12-01T00:00:00Z"), coveredTo: new Date("2026-03-01T00:00:00Z"), lastSuccessAt: null, itemCount: 1, ...over });
  it("supports a claim only for what was actually fetched", () => {
    expect(coverageSupports(cov({}), range)).toBe("full");
    expect(coverageSupports(cov({ coveredTo: new Date("2026-01-15T00:00:00Z") }), range)).toBe("partial");
    expect(coverageSupports(cov({ status: "partial" }), range)).toBe("partial");
    expect(coverageSupports(cov({ status: "failed" }), range)).toBe("none");
    expect(coverageSupports(cov({ coveredFrom: null }), range)).toBe("none");
    expect(coverageSupports(undefined, range)).toBe("none");
    expect(coverageSupports(cov({ coveredFrom: new Date("2026-03-01T00:00:00Z"), coveredTo: new Date("2026-04-01T00:00:00Z") }), range)).toBe("none");
  });
});
