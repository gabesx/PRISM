import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));

const { loadMergeDetails, loadMerges, saveMerges } = await import("./workloadAnalysisStore");

beforeEach(() => db.reset());

describe("loadMerges", () => {
  it("groups the stored accounts by the person they are merged into", async () => {
    db.on("workloadPersonMerge.findMany", [
      { aliasJiraUserId: 2, primaryJiraUserId: 1 },
      { aliasJiraUserId: 3, primaryJiraUserId: 1 },
      { aliasJiraUserId: 6, primaryJiraUserId: 5 },
    ]);
    expect(await loadMerges()).toEqual([{ primaryId: 1, aliasIds: [2, 3] }, { primaryId: 5, aliasIds: [6] }]);
  });
});

describe("loadMergeDetails", () => {
  it("says who is whose account, who merged it and when", async () => {
    db.on("workloadPersonMerge.findMany", [
      {
        aliasJiraUserId: 95395, primaryJiraUserId: 49, createdByUserId: 7, createdAt: new Date("2026-11-16T01:00:00Z"),
        alias: { name: "Abd Aziz Muslim", email: "aziz@gmail.com", isActive: false }, primary: { name: "Abdul Aziz", email: "aziz@allofresh.id" },
      },
    ]);
    db.on("user.findMany", [{ id: 7, name: "Emile" }]);
    expect(await loadMergeDetails()).toEqual([
      { aliasId: 95395, aliasName: "Abd Aziz Muslim", aliasEmail: "aziz@gmail.com", aliasActive: false, primaryId: 49, primaryName: "Abdul Aziz", primaryEmail: "aziz@allofresh.id", mergedAt: "2026-11-16T01:00:00.000Z", mergedBy: "Emile" },
    ]);
  });
});

describe("saveMerges", () => {
  it("replaces the merges in one transaction: keeps what is unchanged, removes the rest, stamps the new ones", async () => {
    const deleted: unknown[] = [];
    const created: unknown[] = [];
    db.on("$transaction", async (fn: (tx: unknown) => Promise<unknown>) => fn(db.prisma));
    db.on("workloadPersonMerge.findMany", [
      { id: 10, aliasJiraUserId: 2, primaryJiraUserId: 1 }, // stays
      { id: 11, aliasJiraUserId: 3, primaryJiraUserId: 1 }, // removed
    ]);
    db.on("workloadPersonMerge.deleteMany", (a: unknown) => (deleted.push(a), { count: 1 }));
    db.on("workloadPersonMerge.createMany", (a: unknown) => (created.push(a), { count: 1 }));
    await saveMerges([{ primaryId: 1, aliasIds: [2, 4, 1] }, { primaryId: 5, aliasIds: [4] }], 7); // 1 can't be its own alias; 4 only once
    expect(deleted).toEqual([{ where: { id: { in: [11] } } }]);
    expect(created).toEqual([{ data: [{ aliasJiraUserId: 4, primaryJiraUserId: 1, createdByUserId: 7 }] }]);
  });

  it("within a scope, leaves a group outside it alone and refuses to take an account from it", async () => {
    const deleted: unknown[] = [];
    db.on("$transaction", async (fn: (tx: unknown) => Promise<unknown>) => fn(db.prisma));
    db.on("workloadPersonMerge.findMany", [
      { id: 10, aliasJiraUserId: 2, primaryJiraUserId: 1 }, // inside the scope [1, 2, 3]
      { id: 11, aliasJiraUserId: 5, primaryJiraUserId: 4 }, // outside it: locked
      { id: 12, aliasJiraUserId: 9, primaryJiraUserId: 3 }, // reaches outside it (9): locked
    ]);
    db.on("workloadPersonMerge.deleteMany", (a: unknown) => (deleted.push(a), { count: 1 }));
    db.on("workloadPersonMerge.createMany", { count: 0 });
    await saveMerges([], 7, [1, 2, 3]);
    expect(deleted).toEqual([{ where: { id: { in: [10] } } }]); // only the group wholly inside the scope goes
    await expect(saveMerges([{ primaryId: 1, aliasIds: [3] }], 7, [1, 2, 3])).rejects.toThrow(/cannot see/); // 3 is in a locked group
    // no scope: everything is replaceable
    deleted.length = 0;
    await saveMerges([], 7, null);
    expect(deleted).toEqual([{ where: { id: { in: [10, 11, 12] } } }]);
  });
});
