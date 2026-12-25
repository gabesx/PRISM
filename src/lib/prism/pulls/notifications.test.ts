import { beforeEach, describe, expect, it, vi } from "vitest";

const db = { count: vi.fn(async (_a: unknown) => 1), findMany: vi.fn(async (_a: unknown) => [] as object[]), updateMany: vi.fn(async (_a: unknown) => ({ count: 2 })) };
vi.mock("@/lib/db", () => ({ prisma: { prismNotification: db } }));
vi.mock("../scope", () => ({ readableRepositoryIds: async () => [7, 8] }));
const { excerptOf, listNotifications, markNotificationsRead, notificationPage, PAGE_SIZE } = await import("./notifications");

const row = (over: object) => ({
  id: 1, kind: "mention", readAt: null, createdAt: new Date("2026-01-01T00:00:00Z"), noteId: 9, actor: { name: "Rina" },
  pullRequest: { id: 3, number: 5, title: "T", repository: { fullName: "o/r" } }, note: { body: "hello", path: null, deletedAt: null }, ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("excerptOf", () => {
  it("is one line of plain text: Markdown marks, links, code blocks and runs of spaces are flattened", () => {
    expect(excerptOf("**Hi** @Rina,\n\n  see [the doc](https://x.test/a) and `foo`\n```js\nalert(1)\n```\nthanks")).toBe("Hi @Rina, see the doc and foo code thanks");
  });
  it("cuts a long comment with an ellipsis and leaves a short one whole", () => {
    expect(excerptOf("short")).toBe("short");
    const long = excerptOf("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith("…")).toBe(true);
  });
  it("keeps the underscores of a name and removes the ones that mark emphasis", () => {
    expect(excerptOf("rename foo_bar and `_private` to MAX_LEN")).toBe("rename foo_bar and _private to MAX_LEN");
    expect(excerptOf("_really_ and __very__ (_yes_), _foo_bar_")).toBe("really and very (yes), foo_bar");
  });
});

describe("listNotifications", () => {
  it("lists a notification that has no comment and no actor", async () => {
    db.findMany.mockResolvedValueOnce([row({ kind: "checks_failed", noteId: null, note: null, actor: null }), row({ id: 2, note: { body: "x", path: "a.ts", deletedAt: null } })]);
    const { items } = await listNotifications({ id: 1 });
    expect(items[0]).toMatchObject({ kind: "checks_failed", noteId: null, actor: null, onFiles: false, excerpt: null });
    expect(items[1]).toMatchObject({ kind: "mention", noteId: 9, actor: "Rina", onFiles: true, excerpt: "x" });
  });
});

describe("notificationPage", () => {
  it("reads one page, newest first, and says how many there are", async () => {
    db.count.mockResolvedValueOnce(4).mockResolvedValueOnce(PAGE_SIZE * 2 + 1);
    expect(await notificationPage({ id: 1 }, { unreadOnly: false, page: 2 })).toMatchObject({ unread: 4, total: PAGE_SIZE * 2 + 1, page: 2, pages: 3 });
    expect(db.findMany.mock.calls[0][0]).toMatchObject({ skip: PAGE_SIZE, take: PAGE_SIZE, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  });
  it("shows the last page when the asked one no longer exists", async () => {
    db.count.mockResolvedValueOnce(3).mockResolvedValueOnce(3);
    expect(await notificationPage({ id: 1 }, { unreadOnly: true, page: 9 })).toMatchObject({ page: 1, pages: 1 });
    expect(db.findMany.mock.calls[0][0]).toMatchObject({ skip: 0, where: { userId: 1, readAt: null } });
  });
});

describe("markNotificationsRead", () => {
  it("marks all only among the ones the list can show, so a hidden one is not lost", async () => {
    await listNotifications({ id: 1 });
    const listed = (db.findMany.mock.calls[0][0] as { where: object }).where;
    await markNotificationsRead({ id: 1 }, { all: true });
    expect(db.updateMany.mock.calls[0][0]).toMatchObject({ where: { ...listed, readAt: null } });
    expect(listed).toMatchObject({ userId: 1, pullRequest: { repositoryId: { in: [7, 8] } } });
  });
  it("marks by id only my own", async () => {
    await markNotificationsRead({ id: 1 }, { ids: [4] });
    expect(db.updateMany.mock.calls[0][0]).toMatchObject({ where: { userId: 1, id: { in: [4] }, readAt: null } });
  });
});
