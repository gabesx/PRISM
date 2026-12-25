import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only (same refusal as the other database tests).
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the quick search database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { QUICK_LIMIT, quickSearch } = await import("./quickSearch");

const GITHUB_ID = BigInt(7_740_000);
const user = { id: 1 }; // everyone may read every onboarded repository
const ids: Record<string, number> = {};

beforeAll(async () => {
  const inst = await prisma.prismInstallation.create({ data: { githubId: GITHUB_ID, accountLogin: "quick-org", accountType: "Organization", status: "active", repositorySelection: "all" } });
  const repo = (n: number, status: string) => prisma.prismRepository.create({ data: { githubId: GITHUB_ID + BigInt(n), installationId: inst.id, fullName: `quick-org/r${n}`, isPrivate: true, defaultBranch: "main", status } });
  const [shown, disabled] = [await repo(1, "onboarded"), await repo(2, "disabled")];
  const pull = async (key: string, repositoryId: number, number: number, title: string, state: string, day: number) => {
    const at = new Date(Date.UTC(2026, 0, day));
    ids[key] = (await prisma.prismPullRequest.create({ data: { repositoryId, number, githubId: GITHUB_ID + BigInt(repositoryId * 1000 + number), title, state, authorLogin: "a", authorKey: "a", baseRef: "main", headRef: "x", headSha: "a".repeat(40), createdAtSrc: at, updatedAtSrc: at, syncedAt: at } })).id;
  };
  await pull("exact", shown.id, 41, "Zebra crossing", "merged", 1);
  for (let i = 0; i < QUICK_LIMIT + 2; i++) await pull(`mention${i}`, shown.id, 500 + i, `Follow-up to 41 part ${i}`, "open", 10 + i);
  await pull("percent", shown.id, 600, "Raise to 100% coverage", "open", 2);
  await pull("hidden", disabled.id, 41, "Zebra in a disabled repository", "open", 20);
});
afterAll(async () => {
  await prisma.prismInstallation.deleteMany({ where: { githubId: GITHUB_ID } });
  await prisma.$disconnect();
});

describe("quickSearch", () => {
  it("puts the pull request with that number first, although newer ones mention it", async () => {
    for (const q of ["41", "#41"]) {
      const found = await quickSearch(user, q);
      expect(found[0]).toEqual({ id: ids.exact, number: 41, title: "Zebra crossing", repository: "quick-org/r1", state: "merged" });
      expect(found.length).toBeLessThanOrEqual(QUICK_LIMIT);
    }
    expect(await quickSearch(user, "41")).toHaveLength(QUICK_LIMIT);
  });
  it("finds words of the title in any order and case, whatever the state, and never one of a disabled repository", async () => {
    expect((await quickSearch(user, "CROSSING zebra")).map((p) => p.id)).toEqual([ids.exact]);
    expect((await quickSearch(user, "zebra")).map((p) => p.id)).toEqual([ids.exact]);
  });
  it("takes the text literally: no wildcards and no search syntax", async () => {
    expect((await quickSearch(user, "100%")).map((p) => p.id)).toEqual([ids.percent]);
    expect(await quickSearch(user, "is:open")).toEqual([]);
  });
  it("answers nothing for an empty text", async () => expect(await quickSearch(user, "  \u0000 ")).toEqual([]));
});
