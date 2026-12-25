import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only. The point: a person's list of documents is theirs alone, bounded, and gone when they disconnect.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the GitHub Docs database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "docs-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { isPinned, listEntries, MAX_PINNED, MAX_RECENT, recordOpened, setPinned } = await import("./entries");
const { deleteConnection, saveConnection } = await import("./connection");

const tokens = (n: string) => ({ accessToken: `ghu_${n}`, refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null });
const created: number[] = [];
let next = 9_000_000 + Math.floor(Math.random() * 1_000_000);
async function person() {
  const u = await prisma.user.create({ data: { name: "docs-entries", email: `docs-entries-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`, role: "user" } });
  created.push(u.id);
  const gh = next++;
  await saveConnection(u.id, { id: BigInt(gh), login: `u${gh}` }, tokens(String(gh)));
  return { id: u.id, gh: String(gh) };
}
const doc = (path: string, ref: string | null = null, repoId = "42") => ({ repoId, repoFullName: "o/web", path, ref });
const paths = async (id: number) => (await listEntries(id)).map((e) => e.path);

let a: { id: number; gh: string };
let b: { id: number; gh: string };
beforeEach(async () => { a = await person(); b = await person(); });
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describe("recent and pinned documents", () => {
  it("newest first, once per document and branch, pinned ones on top, with an address that opens them", async () => {
    await recordOpened(a.id, a.gh, doc("a.md"));
    await recordOpened(a.id, a.gh, doc("b c.md", "feat/x"));
    await recordOpened(a.id, a.gh, doc("a.md", "feat/x"));
    await new Promise((r) => setTimeout(r, 5));
    await recordOpened(a.id, a.gh, doc("a.md"));
    expect((await listEntries(a.id)).map((e) => [e.path, e.ref])).toEqual([["a.md", null], ["a.md", "feat/x"], ["b c.md", "feat/x"]]);
    expect(await setPinned(a.id, doc("b c.md", "feat/x"), true)).toBe("ok");
    expect((await listEntries(a.id))[0]).toMatchObject({ repositoryId: "42", repoFullName: "o/web", path: "b c.md", ref: "feat/x", pinned: true, href: "/prism/docs/42/b%20c.md?ref=feat%2Fx" });
    expect(await isPinned(a.id, "42", "b c.md", "feat/x")).toBe(true);
    expect(await isPinned(a.id, "42", "b c.md", null)).toBe(false);
  });
  it("is each person's own: another person neither sees it nor can pin, unpin or shorten it", async () => {
    await recordOpened(a.id, a.gh, doc("secret.md"));
    await setPinned(a.id, doc("secret.md"), true);
    expect(await listEntries(b.id)).toEqual([]);
    expect(await setPinned(b.id, doc("secret.md"), false)).toBe("not_found");
    expect(await isPinned(b.id, "42", "secret.md", null)).toBe(false);
    await deleteConnection(b.id, null);
    expect(await isPinned(a.id, "42", "secret.md", null)).toBe(true);
  });
  it("keeps the newest recent ones and every pinned one, and refuses too many pins", async () => {
    await recordOpened(a.id, a.gh, doc("pinned.md"));
    await setPinned(a.id, doc("pinned.md"), true);
    for (let i = 0; i < MAX_RECENT + 3; i++) await recordOpened(a.id, a.gh, doc(`d${i}.md`));
    const kept = await paths(a.id);
    expect(kept).toHaveLength(MAX_RECENT + 1);
    expect(kept[0]).toBe("pinned.md");
    expect(kept).not.toContain("d2.md");
    expect(kept).toContain("d3.md");
    for (let i = 3; i < MAX_PINNED + 2; i++) expect(await setPinned(a.id, doc(`d${i}.md`), true)).toBe("ok");
    expect(await setPinned(a.id, doc(`d${MAX_RECENT + 2}.md`), true)).toBe("too_many");
    expect(await setPinned(a.id, doc("d3.md"), true)).toBe("ok"); // already pinned: not one more
  });
  it("is forgotten on disconnect and when another GitHub account is linked, kept when the same one reconnects", async () => {
    await recordOpened(a.id, a.gh, doc("a.md"));
    await saveConnection(a.id, { id: BigInt(a.gh), login: "same" }, tokens("again"));
    expect(await paths(a.id)).toEqual(["a.md"]);
    await saveConnection(a.id, { id: BigInt(next++), login: "other" }, tokens("other"));
    expect(await paths(a.id)).toEqual([]);
    await recordOpened(b.id, b.gh, doc("b.md"));
    await deleteConnection(b.id, null);
    expect(await prisma.prismDocEntry.count({ where: { userId: b.id } })).toBe(0);
  });
  it("a page that finishes loading after a disconnect or a change of account leaves nothing behind", async () => {
    await deleteConnection(a.id, null);
    await recordOpened(a.id, a.gh, doc("late.md"));
    await saveConnection(b.id, { id: BigInt(next++), login: "other" }, tokens("other2"));
    await recordOpened(b.id, b.gh, doc("late.md"));
    expect(await prisma.prismDocEntry.count({ where: { userId: { in: [a.id, b.id] } } })).toBe(0);
  });
});
