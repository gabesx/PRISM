import { describe, expect, it } from "vitest";
import { parseEnvironmentConfig, classifyEnvironment } from "../environments";
import { PROVIDER_MATRIX, incidentSourceConnected, liveDatasets } from "./matrix";
import { addDays, isYmd, parseEndMapping, parseLink, parseMapping, parsePage, planMapping } from "./validate";

const TODAY = "2026-11-06";

describe("parseMapping", () => {
  it("accepts a valid mapping and trims the squad", () => {
    expect(parseMapping({ repositoryId: 3, squad: " Alpha ", effectiveFrom: "2026-11-01" }, TODAY)).toEqual({ ok: true, value: { repositoryId: 3, squad: "Alpha", effectiveFrom: "2026-11-01" } });
  });
  it.each([
    [{ repositoryId: "3", squad: "A", effectiveFrom: "2026-11-01" }],
    [{ repositoryId: 3, squad: "", effectiveFrom: "2026-11-01" }],
    [{ repositoryId: 3, squad: "A<b>", effectiveFrom: "2026-11-01" }],
    [{ repositoryId: 3, squad: "A", effectiveFrom: "2026-02-30" }],
    [{ repositoryId: 3, squad: "A", effectiveFrom: "1999-01-01" }],
    [{ repositoryId: 3, squad: "A", effectiveFrom: "2030-01-01" }],
  ])("rejects %j", (raw) => expect(parseMapping(raw, TODAY).ok).toBe(false));
});

describe("date arithmetic and mapping plan", () => {
  it("addDays crosses month and year boundaries", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(isYmd("2026-13-01")).toBe(false);
  });
  it("ends an earlier open mapping the day before", () => {
    const p = planMapping([{ id: 1, squad: "A", effectiveFrom: "2026-01-01", effectiveTo: null }], "2026-06-01", "B");
    expect(p).toEqual({ ok: true, endOpen: { id: 1, squad: "A", effectiveFrom: "2026-01-01", effectiveTo: null } });
  });
  it("rejects overlap with closed, same-day open, and same-squad mappings", () => {
    expect(planMapping([{ id: 1, squad: "A", effectiveFrom: "2026-01-01", effectiveTo: "2026-06-01" }], "2026-06-01", "B").ok).toBe(false);
    expect(planMapping([{ id: 1, squad: "A", effectiveFrom: "2026-06-01", effectiveTo: null }], "2026-06-01", "B").ok).toBe(false);
    expect(planMapping([{ id: 1, squad: "A", effectiveFrom: "2026-01-01", effectiveTo: null }], "2026-06-01", "A").ok).toBe(false);
  });
  it("allows a new mapping right after a closed one", () => {
    expect(planMapping([{ id: 1, squad: "A", effectiveFrom: "2026-01-01", effectiveTo: "2026-05-31" }], "2026-06-01", "B")).toEqual({ ok: true, endOpen: null });
  });
});

describe("parseEndMapping / parseLink / parsePage", () => {
  it("defaults the end date to today", () => expect(parseEndMapping({ id: 4 }, TODAY)).toEqual({ ok: true, value: { id: 4, effectiveTo: TODAY } }));
  it("links only accept explicit_link", () => {
    expect(parseLink({ incidentId: 1, deploymentId: 2, evidence: "explicit_link", note: "Release notes name this change as the trigger" }).ok).toBe(true);
    expect(parseLink({ incidentId: 1, deploymentId: 2, evidence: "explicit_link" }).ok).toBe(false); // no stated evidence
    expect(parseLink({ incidentId: 1, deploymentId: 2, evidence: "explicit_link", note: "too short" }).ok).toBe(false);
    expect(parseLink({ incidentId: 1, deploymentId: 2 }, false).ok).toBe(true); // removing a link needs no note
    expect(parseLink({ incidentId: 1, deploymentId: 2, evidence: "time_window_candidate" }).ok).toBe(false);
    expect(parseLink({ incidentId: 1, deploymentId: 2 }).ok).toBe(false);
  });
  it("bounds pagination", () => {
    expect(parsePage(new URLSearchParams(""))).toEqual({ page: 1, pageSize: 50 });
    expect("error" in parsePage(new URLSearchParams("pageSize=101"))).toBe(true);
    expect("error" in parsePage(new URLSearchParams("page=0"))).toBe(true);
    expect("error" in parsePage(new URLSearchParams("page=abc"))).toBe(true);
  });
});

describe("environment config round trip", () => {
  it("normalises, dedupes, rejects both-lists, and classifies exact names only", () => {
    const p = parseEnvironmentConfig({ production: ["Production", " production "], nonProduction: ["staging"] });
    expect(p).toEqual({ ok: true, config: { production: ["production"], nonProduction: ["staging"] } });
    if (!p.ok) return;
    expect(parseEnvironmentConfig(JSON.parse(JSON.stringify(p.config)))).toEqual(p);
    expect(classifyEnvironment("prod", p.config)).toBe("unknown");
    expect(parseEnvironmentConfig({ production: ["x"], nonProduction: ["X"] }).ok).toBe(false);
  });
});

describe("provider matrix", () => {
  it("GitHub is live for four datasets and nothing else is live", () => {
    expect(liveDatasets("github")).toEqual(["pull_requests", "commits", "pipelines", "deployments"]);
    for (const p of PROVIDER_MATRIX.filter((x) => x.provider !== "github")) expect(p.cells.some((c) => c.status === "live")).toBe(false);
  });
  it("incidents are not connected", () => expect(incidentSourceConnected()).toBe(false));
});
