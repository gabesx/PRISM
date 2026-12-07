import { describe, expect, it } from "vitest";
import { computeSquadCapacity, type CapacityInput } from "@/lib/capacity/calc";
import { applyScenario, parseOps, parseTarget, readStoredTarget, restoreScenario } from "./scenario";

const deepFreeze = <T,>(o: T): T => { if (o && typeof o === "object") { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; };
const base = (): CapacityInput => ({
  squad: "A", period: { start: "2026-03-02", end: "2026-03-13" },
  memberships: [1, 2].map((id) => ({ id, jiraUserId: id, squad: "A", allocationPct: 100, validFrom: "2026-01-01", validTo: null, source: "manual" })),
  schedules: [1, 2].map((id) => ({ id: 10 + id, jiraUserId: id, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: null, validFrom: "2026-01-01", validTo: null, source: "manual" })),
  holidays: {}, leave: {}, adjustments: [],
});
const hours = (i: CapacityInput) => computeSquadCapacity(i).totals.deliveryHours;

describe("scenarios", () => {
  it("never modify their inputs (isolated from real records)", () => {
    const input = deepFreeze(base());
    const r = applyScenario(input, 40, [{ type: "person_unavailable", jiraUserId: 1, startDate: "2026-03-02", endDate: "2026-03-06" }, { type: "scope_change", percent: 20 }]);
    expect(hours(input)).toBe(160);
    expect(hours(r.input)).toBe(120);
    expect(r.demandPoints).toBe(48);
  });
  it("one engineer unavailable for five days removes five working days", () => {
    expect(hours(applyScenario(base(), 40, [{ type: "person_unavailable", jiraUserId: 2, startDate: "2026-03-02", endDate: "2026-03-06" }]).input)).toBe(120);
  });
  it("two additional engineers add their hours, labelled hypothetical", () => {
    const r = applyScenario(base(), 40, [{ type: "add_engineers", count: 2, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], allocationPct: 50, holidayRegion: null }]);
    expect(hours(r.input)).toBe(160 + 80);
    expect(computeSquadCapacity(r.input).people.filter((p) => p.jiraUserId < 0).every((p) => p.sources.includes("scenario (hypothetical)"))).toBe(true);
  });
  it("allocation change, scope increase, deferred work and a dependency delay", () => {
    expect(hours(applyScenario(base(), 40, [{ type: "allocation_change", jiraUserId: 1, allocationPct: 50 }]).input)).toBe(120);
    expect(applyScenario(base(), 100, [{ type: "scope_change", percent: 20 }]).demandPoints).toBe(120);
    expect(applyScenario(base(), 100, [{ type: "defer_work", points: 30 }]).demandPoints).toBe(70);
    expect(applyScenario(base(), 10, [{ type: "defer_work", points: 30 }]).demandPoints).toBe(0);
    const delayed = applyScenario(base(), 40, [{ type: "dependency_delay", days: 7 }]); // Mon 2 - Sun 8: five working days lost for both
    expect(hours(delayed.input)).toBe(160 - 80);
  });
  it("keeps unknown demand unknown", () => {
    expect(applyScenario(base(), null, [{ type: "scope_change", percent: 50 }]).demandPoints).toBeNull();
  });
  it("an empty scenario reproduces the baseline exactly (reset to baseline)", () => {
    expect(computeSquadCapacity(applyScenario(base(), 5, []).input)).toEqual(computeSquadCapacity(base()));
  });
});

describe("parseOps", () => {
  it("accepts valid operations and rejects bad ones", () => {
    expect(parseOps([{ type: "scope_change", percent: 20 }]).ok).toBe(true);
    for (const bad of [[{ type: "scope_change", percent: 900 }], [{ type: "add_engineers", count: 50, hoursPerDay: 8, workDays: [1], allocationPct: 100 }], [{ type: "nope" }], "x", [{ type: "person_unavailable", jiraUserId: 1, startDate: "2026-03-09", endDate: "2026-03-02" }], Array(13).fill({ type: "scope_change", percent: 1 })]) {
      expect(parseOps(bad).ok).toBe(false);
    }
  });
});

describe("scenario target", () => {
  it("accepts a sprint target or a valid custom period and tags the version", () => {
    expect(parseTarget({ sprintId: 7, demandPoints: 12 })).toEqual({ ok: true, target: { v: 1, sprintId: 7, start: null, end: null, demandPoints: 12, asOf: null } });
    expect(parseTarget({ start: "2026-03-02", end: "2026-03-13", asOf: "2026-03-01" })).toEqual({ ok: true, target: { v: 1, sprintId: null, start: "2026-03-02", end: "2026-03-13", demandPoints: null, asOf: "2026-03-01" } });
  });
  it("refuses malformed targets", () => {
    for (const bad of [null, [], {}, { sprintId: 0 }, { sprintId: "7" }, { start: "2026-03-02" }, { start: "2026-03-13", end: "2026-03-02" }, { start: "2026-03-02", end: "bad" }, { sprintId: 1, demandPoints: -1 }, { start: "2026-01-01", end: "2030-01-01" }]) {
      expect(parseTarget(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  it("reads legacy or untagged stored targets as not saved, without throwing", () => {
    for (const legacy of [{}, null, [], "x", { sprintId: 7 }, { sprintId: null, start: "2026-03-02", end: "2026-03-13", demandPoints: null }, { v: 2, sprintId: 7 }, { v: 1, sprintId: -3 }]) {
      expect(readStoredTarget(legacy)).toEqual({ status: "not_saved" });
    }
    expect(readStoredTarget({ v: 1, sprintId: 7, start: null, end: null, demandPoints: null, asOf: null }).status).toBe("saved");
  });
  it("restores operations and target together; a legacy row restores operations only", () => {
    const ops = [{ type: "scope_change", percent: 10 }];
    const saved = restoreScenario({ squad: "A", ops, target: readStoredTarget({ v: 1, sprintId: null, start: "2026-03-02", end: "2026-03-13", demandPoints: 30, asOf: null }) });
    expect(saved).toEqual({ ok: true, restored: { ops, target: { squad: "A", sprintId: null, start: "2026-03-02", end: "2026-03-13", demand: "30", asOf: "" } } });
    expect(restoreScenario({ squad: "A", ops, target: readStoredTarget({}) })).toEqual({ ok: true, restored: { ops, target: null } });
    expect(restoreScenario({ squad: "A", ops: [{ type: "nope" }], target: { status: "not_saved" } }).ok).toBe(false);
  });
});
