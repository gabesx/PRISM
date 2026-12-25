import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

// Which connection pool sync writes use, and that a pull request is locked before it is read. The behaviour itself is in sync.db.test.ts.
const background = createPrismaMock();
const requests = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: requests.prisma, syncDb: () => background.prisma }));
const { removePullRequest, upsertConversation, upsertPullRequest } = await import("./store");
const { mapPullRequest } = await import("./mapper");
const { pr } = await import("./testGithub");

beforeEach(() => {
  background.reset();
  requests.reset();
  for (const [k, v] of Object.entries({
    "prismPullRequest.findUnique": null, "prismPullRequest.create": { id: 1 }, "prismPullRequest.update": { id: 1 }, "prismPullRequest.deleteMany": { count: 1 },
    "prismPrLabel.deleteMany": { count: 0 }, "prismPrPerson.deleteMany": { count: 0 }, "prismPrReview.findMany": [], "prismCheck.deleteMany": { count: 0 }, "prismCheck.createMany": { count: 1 },
    "prismPrComment.findMany": [],
  })) background.on(k, v);
});

describe("sync writes", () => {
  it("take the lock of that pull request before reading what is held", async () => {
    await upsertPullRequest(7, mapPullRequest(pr(3))!);
    expect(background.callKeys().slice(0, 3)).toEqual(["$transaction", "$personLock", "prismPullRequest.findUnique"]);
    expect(background.calls[1].args).toEqual([7, 3]);
  });
  it("use the background pool only, so a long pass never takes a connection a page needs", async () => {
    await upsertPullRequest(7, mapPullRequest(pr(3))!);
    await upsertConversation(1, { issue: { rows: [], complete: true }, review: { rows: [], complete: true } });
    await removePullRequest(7, 3);
    expect(requests.calls).toEqual([]);
  });
});
