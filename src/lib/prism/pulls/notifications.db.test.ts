import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only (same refusal as the other database tests). Covers what a mock and `prisma migrate diff` cannot: the CHECK
// constraint on the kind of a notification lives in the migrations only, so a kind added to the code alone is refused by the database at run time.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the notification database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { listNotifications, markNotificationsRead, NOTIFICATION_KINDS, notificationPage } = await import("./notifications");

const GITHUB_ID = BigInt(7_730_001);
let userId = 0;
let otherId = 0;
let pullRequestId = 0;

beforeAll(async () => {
  const now = new Date();
  userId = (await prisma.user.create({ data: { name: "Notified", email: `notified-${Date.now()}@example.test` } })).id;
  otherId = (await prisma.user.create({ data: { name: "Other", email: `other-${Date.now()}@example.test` } })).id;
  const inst = await prisma.prismInstallation.create({ data: { githubId: GITHUB_ID, accountLogin: "notify-org", accountType: "Organization", status: "active", repositorySelection: "all" } });
  const repo = await prisma.prismRepository.create({ data: { githubId: GITHUB_ID, installationId: inst.id, fullName: "notify-org/repo", isPrivate: true, defaultBranch: "main", status: "onboarded" } });
  pullRequestId = (
    await prisma.prismPullRequest.create({
      data: { repositoryId: repo.id, number: 1, githubId: GITHUB_ID, title: "t", state: "open", authorLogin: "a", authorKey: "a", baseRef: "main", headRef: "x", headSha: "a".repeat(40), createdAtSrc: now, updatedAtSrc: now, syncedAt: now },
    })
  ).id;
});
afterAll(async () => {
  await prisma.prismInstallation.deleteMany({ where: { githubId: GITHUB_ID } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
  await prisma.$disconnect();
});

describe("the kinds the database accepts", () => {
  it.each(NOTIFICATION_KINDS)("stores a %s notification, without a comment or an actor", async (kind) => {
    const row = await prisma.prismNotification.create({ data: { userId, kind, pullRequestId } });
    expect(row).toMatchObject({ kind, noteId: null, actorId: null });
  });
  it("refuses a kind the code does not know", async () => {
    await expect(prisma.prismNotification.create({ data: { userId, kind: "unknown", pullRequestId } })).rejects.toThrow(/prism_notifications_kind_ck/);
  });
});

describe("whose notifications", () => {
  it("shows and marks a person only their own, on the bell and on the page", async () => {
    const theirs = await prisma.prismNotification.create({ data: { userId: otherId, kind: "executor", pullRequestId } });
    const mine = await notificationPage({ id: userId }, { unreadOnly: false, page: 1 });
    expect(mine.total).toBe(NOTIFICATION_KINDS.length);
    expect(mine.items.map((i) => i.id)).not.toContain(theirs.id);
    expect((await listNotifications({ id: userId })).items.map((i) => i.id)).not.toContain(theirs.id);
    expect(await markNotificationsRead({ id: userId }, { ids: [theirs.id] })).toBe(0);
    await markNotificationsRead({ id: userId }, { all: true });
    expect((await prisma.prismNotification.findUniqueOrThrow({ where: { id: theirs.id } })).readAt).toBeNull();
    expect(await notificationPage({ id: userId }, { unreadOnly: true, page: 1 })).toMatchObject({ unread: 0, total: 0, items: [] });
    expect(await notificationPage({ id: otherId }, { unreadOnly: true, page: 1 })).toMatchObject({ unread: 1, total: 1 });
  });
  it("hides them, and leaves them out of the count, when the repository is disabled", async () => {
    await prisma.prismRepository.updateMany({ where: { githubId: GITHUB_ID }, data: { status: "disabled" } });
    expect(await notificationPage({ id: otherId }, { unreadOnly: false, page: 1 })).toMatchObject({ unread: 0, total: 0, items: [] });
    await prisma.prismRepository.updateMany({ where: { githubId: GITHUB_ID }, data: { status: "onboarded" } });
  });
});
