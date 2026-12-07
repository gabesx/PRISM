import { describe, expect, it } from "vitest";
import { buildWipMatrix, filterCells, personTouchesLock } from "./workload";

const squadByUserId = new Map<number, string | null>([
  [1, "Checkout"],
  [2, "Discovery"],
  [3, null],
]);

const issues = [
  { assigneeId: 1, projectKey: "CHECK", workflow: "in_progress" as const, points: 13 },
  { assigneeId: 1, projectKey: "AF", workflow: "in_progress" as const, points: 8 },
  { assigneeId: 1, projectKey: "CHECK", workflow: "done" as const, points: 5 },
  { assigneeId: 2, projectKey: "AF", workflow: "in_progress" as const, points: 11 },
  { assigneeId: 3, projectKey: "AF", workflow: "in_progress" as const, points: 2 },
];

describe("buildWipMatrix", () => {
  it("sums only in-progress SP by assignee squad × issue project", () => {
    const { cells } = buildWipMatrix(issues, squadByUserId);
    const checkoutCheck = cells.find((c) => c.squad === "Checkout" && c.project === "CHECK");
    expect(checkoutCheck?.points).toBe(13);
    expect(checkoutCheck?.issueCount).toBe(1);
    expect(cells.find((c) => c.squad === "Checkout" && c.project === "AF")?.points).toBe(8);
  });

  it("labels null squad and null project as Unassigned", () => {
    const { cells } = buildWipMatrix(issues, squadByUserId);
    expect(cells.find((c) => c.squad === "Unassigned" && c.project === "AF")?.points).toBe(2);
  });
});

describe("filterCells AND lock", () => {
  const cells = buildWipMatrix(issues, squadByUserId).cells;

  it("keeps full grid when both unlocked", () => {
    expect(filterCells(cells, { squad: null, project: null }).length).toBeGreaterThan(1);
  });

  it("intersects squad AND project when both set", () => {
    const locked = filterCells(cells, { squad: ["Checkout"], project: ["CHECK"] });
    expect(locked).toHaveLength(1);
    expect(locked[0].points).toBe(13);
  });

  it("ORs within an axis — either squad in the set matches", () => {
    const locked = filterCells(cells, { squad: ["Checkout", "Discovery"], project: null });
    expect(locked.map((c) => c.squad).sort()).toEqual(["Checkout", "Checkout", "Discovery"]);
  });
});

describe("personTouchesLock", () => {
  it("requires both squad and any matching issue project", () => {
    expect(personTouchesLock("Checkout", ["AF", "CHECK"], { squad: ["Checkout"], project: ["CHECK"] })).toBe(true);
    expect(personTouchesLock("Checkout", ["AF"], { squad: ["Checkout"], project: ["CHECK"] })).toBe(false);
    expect(personTouchesLock("Discovery", ["CHECK"], { squad: ["Checkout"], project: ["CHECK"] })).toBe(false);
    expect(personTouchesLock("Checkout", ["AF"], { squad: null, project: null })).toBe(true);
  });

  it("matches when the person's squad is any one of the locked set", () => {
    expect(personTouchesLock("Discovery", ["AF"], { squad: ["Checkout", "Discovery"], project: null })).toBe(true);
    expect(personTouchesLock("Payments", ["AF"], { squad: ["Checkout", "Discovery"], project: null })).toBe(false);
  });
});
