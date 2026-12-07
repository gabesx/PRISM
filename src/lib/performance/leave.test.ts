import { describe, expect, it } from "vitest";
import { groupLeaveDates, jiraUserInLeaveScope, personLeaveVisibleIds } from "@/lib/performance/leave";
import { testUser } from "@/lib/performance/test-fixtures";

describe("groupLeaveDates", () => {
  it("groups YYYY-MM-DD strings per user", () => {
    const map = groupLeaveDates([
      { jiraUserId: 1, onDate: new Date("2026-01-07T00:00:00.000Z") },
      { jiraUserId: 1, onDate: new Date("2026-01-08T00:00:00.000Z") },
      { jiraUserId: 2, onDate: new Date("2026-01-07T00:00:00.000Z") },
    ]);
    expect(map.get(1)).toEqual(["2026-01-07", "2026-01-08"]);
    expect(map.get(2)).toEqual(["2026-01-07"]);
  });

  it("returns an empty map for no rows", () => {
    expect(groupLeaveDates([]).size).toBe(0);
  });
});

describe("personLeaveVisibleIds", () => {
  it("does not scope admins (manage_users) even when the actor has a team slice", () => {
    expect(personLeaveVisibleIds(testUser({ role: "admin" }), [1, 2])).toBeNull();
  });

  it("keeps a manager's performance visibility as the leave roster", () => {
    expect(personLeaveVisibleIds(testUser({ role: "manager" }), [7, 8])).toEqual([7, 8]);
    expect(personLeaveVisibleIds(testUser({ role: "manager" }), null)).toBeNull();
  });
});

describe("jiraUserInLeaveScope", () => {
  it("allows everyone when unrestricted", () => {
    expect(jiraUserInLeaveScope(null, 99)).toBe(true);
  });

  it("allows only ids in the manager's slice", () => {
    expect(jiraUserInLeaveScope([7], 7)).toBe(true);
    expect(jiraUserInLeaveScope([7], 8)).toBe(false);
    expect(jiraUserInLeaveScope([], 7)).toBe(false);
  });
});
