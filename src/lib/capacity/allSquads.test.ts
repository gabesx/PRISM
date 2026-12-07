import { describe, expect, it } from "vitest";
import { aggregateSquads, ALL_SQUADS, type SquadPart } from "./allSquads";
import type { SquadCapacity } from "./calc";

const totals = (o: Partial<SquadCapacity["totals"]>): SquadCapacity["totals"] => ({ members: 1, knownMembers: 1, partialMembers: 0, unknownMembers: 0, availableDays: 10, availableHours: 80, nonDeliveryHours: 8, deliveryHours: 72, plannedHours: 0, complete: true, zeroCapacity: false, allocationPct: null, allocationNote: null, ...o });
const part = (squad: string, o: Partial<SquadCapacity["totals"]>, people: SquadPart["people"], suppressed = false): SquadPart => ({ squad, suppressed, totals: totals(o), people });

describe("aggregateSquads", () => {
  it("sums the squad figures, counts a split person once, and sorts alphabetically", () => {
    const r = aggregateSquads([
      part("Zeta", { availableDays: 5, availableHours: 40, deliveryHours: 36, nonDeliveryHours: 4 }, [{ jiraUserId: 1, status: "known" }]),
      part("Alpha", { members: 2, availableDays: 15, availableHours: 120, deliveryHours: 108, nonDeliveryHours: 12 }, [{ jiraUserId: 1, status: "known" }, { jiraUserId: 2, status: "known" }]),
    ]);
    expect(r.squads.map((s) => s.squad)).toEqual(["Alpha", "Zeta"]);
    expect(r.totals).toMatchObject({ members: 2, availableDays: 20, availableHours: 160, deliveryHours: 144, nonDeliveryHours: 16, complete: true });
  });
  it("is incomplete when any squad is, and unknown stays unknown (not added as zero)", () => {
    const r = aggregateSquads([
      part("A", {}, [{ jiraUserId: 1, status: "known" }]),
      part("B", { members: 2, unknownMembers: 1, complete: false, availableHours: 40 }, [{ jiraUserId: 2, status: "unknown" }, { jiraUserId: 3, status: "known" }]),
    ]);
    expect(r.totals).toMatchObject({ complete: false, unknownMembers: 1, knownMembers: 2, members: 3, availableHours: 120 });
    expect(r.squads[1]).toMatchObject({ status: "incomplete", complete: false });
  });
  it("uses the worst status for a person who is in several squads", () => {
    const r = aggregateSquads([part("A", {}, [{ jiraUserId: 1, status: "known" }]), part("B", { complete: false, partialMembers: 1 }, [{ jiraUserId: 1, status: "partial" }])]);
    expect(r.totals).toMatchObject({ members: 1, partialMembers: 1, knownMembers: 0 });
  });
  it("leaves hidden squads out of every total and marks the result incomplete", () => {
    const r = aggregateSquads([part("A", {}, [{ jiraUserId: 1, status: "known" }]), part("B", { members: 2, availableHours: 999 }, [{ jiraUserId: 9, status: "known" }], true)]);
    expect(r.hiddenSquads).toBe(1);
    expect(r.squads[1]).toMatchObject({ status: "hidden", members: 0, availableHours: 0 });
    expect(r.totals).toMatchObject({ members: 1, availableHours: 80, complete: false });
  });
  it("an empty squad does not make the result incomplete; no members at all is not complete", () => {
    expect(aggregateSquads([part("A", {}, [{ jiraUserId: 1, status: "known" }]), part("E", { members: 0, complete: false, availableHours: 0 }, [])]).totals.complete).toBe(true);
    expect(aggregateSquads([part("E", { members: 0, complete: false }, [])]).totals.complete).toBe(false);
  });
  it("is incomplete when the squad list was truncated, and flags a known zero", () => {
    expect(aggregateSquads([part("A", {}, [{ jiraUserId: 1, status: "known" }])], { squadCount: 70 }).totals.complete).toBe(false);
    expect(aggregateSquads([part("A", { availableDays: 0, availableHours: 0, deliveryHours: 0, nonDeliveryHours: 0 }, [{ jiraUserId: 1, status: "known" }])]).totals.zeroCapacity).toBe(true);
  });
  it("uses a sentinel no ordinary name collides with", () => expect(ALL_SQUADS).toBe("__all__"));
});
