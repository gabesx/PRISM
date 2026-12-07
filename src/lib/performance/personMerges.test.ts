import { describe, expect, it } from "vitest";
import { accountsOf, aliasToPrimary, remapAssignees, mergeIssueSets, remapLeave, resolvePrimary, sanitizeMerges, withoutAliases } from "./personMerges";

describe("sanitizeMerges", () => {
  it("keeps valid groups and drops everything else", () => {
    expect(sanitizeMerges(null)).toEqual([]);
    expect(sanitizeMerges([{ primaryId: 1, aliasIds: [2, 3] }, { primaryId: 4, aliasIds: [] }, "x", { primaryId: "5", aliasIds: [6] }, { primaryId: 7 }])).toEqual([
      { primaryId: 1, aliasIds: [2, 3] },
    ]);
  });

  it("never lets an account be its own alias, repeat, or be in two groups", () => {
    expect(sanitizeMerges([{ primaryId: 1, aliasIds: [1, 2, 2, -3, 1.5] }, { primaryId: 2, aliasIds: [9] }, { primaryId: 5, aliasIds: [2, 6] }])).toEqual([
      { primaryId: 1, aliasIds: [2] },
      { primaryId: 5, aliasIds: [6] },
    ]);
  });
});

describe("applying merges", () => {
  const merges = [{ primaryId: 1, aliasIds: [2, 3] }];
  const map = aliasToPrimary(merges);

  it("maps accounts to the person", () => {
    expect(resolvePrimary(2, map)).toBe(1);
    expect(resolvePrimary(1, map)).toBe(1);
    expect(resolvePrimary(9, map)).toBe(9);
    expect(accountsOf(1, merges)).toEqual([1, 2, 3]);
    expect(accountsOf(9, merges)).toEqual([9]);
  });

  it("lists a merged person once", () => {
    expect(withoutAliases([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], map).map((p) => p.id)).toEqual([1, 4]);
  });

  it("gives a merged account's issues to the person, and leaves the rest alone", () => {
    const issues = [{ assigneeId: 2 }, { assigneeId: 1 }, { assigneeId: null }, { assigneeId: 9 }];
    expect(remapAssignees(issues, map).map((i) => i.assigneeId)).toEqual([1, 1, null, 9]);
    expect(remapAssignees(issues, new Map())).toBe(issues);
  });

  it("gives leave to the person and counts a day on both accounts once", () => {
    const rows = [
      { jiraUserId: 1, onDate: "2026-03-02" },
      { jiraUserId: 2, onDate: "2026-03-02" },
      { jiraUserId: 3, onDate: "2026-03-03" },
      { jiraUserId: 9, onDate: "2026-03-02" },
    ];
    expect(remapLeave(rows, map)).toEqual([
      { jiraUserId: 1, onDate: "2026-03-02" },
      { jiraUserId: 1, onDate: "2026-03-03" },
      { jiraUserId: 9, onDate: "2026-03-02" },
    ]);
  });

  it("adds a later load's issues without repeating one already there, and leaves a single load untouched", () => {
    expect(mergeIssueSets([[{ issueKey: "A" }, { issueKey: "B" }], [{ issueKey: "B" }, { issueKey: "C" }], [{ issueKey: "C" }, { issueKey: "D" }]]).map((i) => i.issueKey)).toEqual(["A", "B", "C", "D"]);
    const one = [{ issueKey: "A" }, { issueKey: "A" }];
    expect(mergeIssueSets([one])).toBe(one); // even a repeated key within the one load stays
    expect(mergeIssueSets([])).toEqual([]);
  });
});
