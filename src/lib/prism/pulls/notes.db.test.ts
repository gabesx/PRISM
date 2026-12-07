import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { iso, pr } from "../sync/testGithub";

// Real PostgreSQL, throwaway database only. Dashboard comments on a pull request: who may read, write, reply, edit and delete, that they are tied to the
// internal pull request id, never reach another pull request, and that nothing about their text lands in the audit log.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM notes database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "prism-notes-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { mapPullRequest } = await import("../sync/mapper");
const { upsertPullRequest, removePullRequest } = await import("../sync/store");
const { createNote, deleteNote, editNote, loadNotes } = await import("./notes");
const { listNotifications, markNotificationsRead } = await import("./notifications");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
type U = Awaited<ReturnType<typeof mkUser>>;
let A: number, B: number;
let writer: U, writer2: U, viewer: U, noCap: U, outsider: U;
let pr1: number, pr2: number, prB: number;

async function clean() {
  for (const t of ["prismNotification", "prismPrNoteMention", "prismPrNote", "prismPrExecutor", "prismPrComment", "prismPrReview", "prismPrPerson", "prismPrLabel", "prismCheck", "prismPullRequest", "prismSyncQueueItem", "prismSyncRun", "prismSyncState", "prismRepositoryGrant", "prismRepository", "prismInstallation"] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  }
  await prisma.$executeRawUnsafe(`delete from audit_logs where action like 'prism.note%'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-note-${tag}%'`);
  invalidateSettingsSnapshot();
}
// extraPermissions is how a person is given prism_access / prism_comment (see lib/permissions.ts).
const mkUser = (n: string, perms: string[]) => prisma.user.create({ data: { name: n, email: `prism-note-${tag}-${n.toLowerCase()}@test.local`, role: "user", extraPermissions: JSON.stringify(perms) } });
const grant = (userId: number, repositoryId: number, level: "viewer" | "commenter") => prisma.prismRepositoryGrant.create({ data: { userId, repositoryId, level } });
async function add(repo: number, n: number) {
  await upsertPullRequest(repo, mapPullRequest(pr(n, { updatedAt: iso(-n), createdAt: iso(-n - 10), title: `PR ${n} SECRET-TITLE` }))!);
  return (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: repo, number: n } })).id;
}

beforeEach(async () => {
  await clean();
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9101), accountLogin: "allofresh", accountType: "Organization" } });
  const repo = async (id: number, name: string) => (await prisma.prismRepository.create({ data: { githubId: BigInt(id), installationId: inst.id, fullName: `allofresh/${name}`, status: "onboarded" } })).id;
  A = await repo(6001, "alpha");
  B = await repo(6002, "bravo");
  writer = await mkUser("Writer", ["prism_access", "prism_comment"]);
  writer2 = await mkUser("Writertwo", ["prism_access", "prism_comment"]);
  viewer = await mkUser("Viewer", ["prism_access", "prism_comment"]); // has the capability but only a viewer grant
  noCap = await mkUser("Nocap", ["prism_access"]); // commenter grant but no prism_comment capability
  outsider = await mkUser("Outsider", ["prism_access", "prism_comment"]);
  await grant(writer.id, A, "commenter");
  await grant(writer2.id, A, "commenter");
  await grant(viewer.id, A, "viewer");
  await grant(noCap.id, A, "commenter");
  await grant(outsider.id, B, "commenter");
  pr1 = await add(A, 1);
  pr2 = await add(A, 2);
  prB = await add(B, 1);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("who may read and who may write", () => {
  it("anyone who can open the pull request reads; only capability + commenter grant writes", async () => {
    await createNote(writer, pr1, "first", null);
    expect((await loadNotes(viewer, pr1))?.canComment).toBe(false);
    expect((await loadNotes(noCap, pr1))?.canComment).toBe(false);
    expect((await loadNotes(writer, pr1))?.canComment).toBe(true);
    expect((await loadNotes(viewer, pr1))?.threads.map((t) => t.body)).toEqual(["first"]);
    for (const who of [viewer, noCap]) expect(await createNote(who, pr1, "nope", null), who.name).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await prisma.prismPrNote.count()).toBe(1);
  });
  it("a pull request in a repository you hold no grant on is not found, for read and write, and an administrator without a grant gets nothing", async () => {
    const admin = await prisma.user.create({ data: { name: "Adm", email: `prism-note-${tag}-adm@test.local`, role: "admin" } });
    for (const who of [outsider, admin]) {
      expect(await loadNotes(who, pr1)).toBeNull();
      expect(await createNote(who, pr1, "hi", null)).toMatchObject({ ok: false, reason: "not_found" });
    }
    expect(await loadNotes(writer, prB)).toBeNull();
    for (const id of [0, -1, 999999, 1.5, Number.NaN]) expect(await createNote(writer, id, "x", null), String(id)).toMatchObject({ ok: false, reason: "not_found" });
  });
  it("revoking the grant stops reading and writing at once", async () => {
    await createNote(writer, pr1, "x", null);
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: writer.id }, data: { revokedAt: new Date() } });
    expect(await loadNotes(writer, pr1)).toBeNull();
    expect(await createNote(writer, pr1, "y", null)).toMatchObject({ ok: false, reason: "not_found" });
  });
});

describe("comments and replies are tied to their pull request", () => {
  it("a comment on one pull request is not on another", async () => {
    await createNote(writer, pr1, "on one", null);
    expect((await loadNotes(writer, pr2))?.threads).toEqual([]);
    expect((await loadNotes(writer, pr1))?.threads).toHaveLength(1);
  });
  it("replies nest one level, oldest first, under their comment", async () => {
    const c = await createNote(writer, pr1, "question", null);
    if (!c.ok) throw new Error("setup");
    await createNote(writer2, pr1, "answer 1", c.id);
    await createNote(writer, pr1, "answer 2", c.id);
    const t = (await loadNotes(viewer, pr1))!.threads;
    expect(t).toHaveLength(1);
    expect(t[0].replies.map((r) => [r.author?.name, r.body])).toEqual([["Writertwo", "answer 1"], ["Writer", "answer 2"]]);
    expect((await loadNotes(viewer, pr1))!.total).toBe(3);
  });
  it("refuses a reply to a reply, to a comment on another pull request, to a missing comment, or to a deleted one", async () => {
    const c = await createNote(writer, pr1, "c", null);
    if (!c.ok) throw new Error("setup");
    const r = await createNote(writer, pr1, "r", c.id);
    if (!r.ok) throw new Error("setup");
    expect(await createNote(writer, pr1, "rr", r.id)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await createNote(writer, pr2, "cross", c.id)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await createNote(writer, pr1, "ghost", 987654)).toMatchObject({ ok: false, reason: "invalid" });
    const d = await createNote(writer, pr1, "to delete", null);
    if (!d.ok) throw new Error("setup");
    await deleteNote(writer, pr1, d.id);
    expect(await createNote(writer, pr1, "late", d.id)).toMatchObject({ ok: false, reason: "invalid" });
  });
  it("refuses empty and over-long text", async () => {
    expect(await createNote(writer, pr1, "   ", null)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await createNote(writer, pr1, "a".repeat(10_001), null)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await prisma.prismPrNote.count()).toBe(0);
  });
});

describe("edit and delete", () => {
  it("only the author edits or deletes; others are refused and nothing changes", async () => {
    const c = await createNote(writer, pr1, "mine", null);
    if (!c.ok) throw new Error("setup");
    expect(await editNote(writer2, pr1, c.id, "hijack")).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await deleteNote(writer2, pr1, c.id)).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await editNote(writer, pr1, c.id, "changed")).toMatchObject({ ok: true });
    const row = await prisma.prismPrNote.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.body).toBe("changed");
    expect(row.editedAt).not.toBeNull();
    expect((await loadNotes(writer, pr1))!.threads[0]).toMatchObject({ mine: true, editedAt: expect.any(String) });
    expect((await loadNotes(writer2, pr1))!.threads[0].mine).toBe(false);
  });
  it("a note is only reachable through its own pull request", async () => {
    const c = await createNote(writer, pr1, "mine", null);
    if (!c.ok) throw new Error("setup");
    expect(await editNote(writer, pr2, c.id, "x")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await deleteNote(writer, pr2, c.id)).toMatchObject({ ok: false, reason: "not_found" });
  });
  it("delete erases the text but keeps replies in place; a deleted comment with no replies disappears; a deleted note cannot be edited back", async () => {
    const c = await createNote(writer, pr1, "secret words", null);
    if (!c.ok) throw new Error("setup");
    await createNote(writer2, pr1, "a reply", c.id);
    expect(await deleteNote(writer, pr1, c.id)).toMatchObject({ ok: true });
    expect((await prisma.prismPrNote.findUniqueOrThrow({ where: { id: c.id } })).body).toBe("");
    const t = (await loadNotes(writer2, pr1))!;
    expect(t.threads[0]).toMatchObject({ deleted: true, body: null });
    expect(t.threads[0].replies[0].body).toBe("a reply");
    expect(t.total).toBe(1);
    expect(await editNote(writer, pr1, c.id, "revived")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await deleteNote(writer, pr1, c.id)).toMatchObject({ ok: false, reason: "not_found" });
    const lone = await createNote(writer, pr2, "lone", null);
    if (!lone.ok) throw new Error("setup");
    await deleteNote(writer, pr2, lone.id);
    expect((await loadNotes(writer, pr2))!.threads).toEqual([]);
  });
  it("a person who lost the commenter grant can still read and delete their own comment but not edit or add", async () => {
    const c = await createNote(writer, pr1, "mine", null);
    if (!c.ok) throw new Error("setup");
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: writer.id }, data: { level: "viewer" } });
    expect(await editNote(writer, pr1, c.id, "x")).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await createNote(writer, pr1, "y", null)).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await deleteNote(writer, pr1, c.id)).toMatchObject({ ok: true });
  });
});

describe("comments on a diff line", () => {
  const at = { path: "src/a.ts", line: 7, side: "R" } as const;
  it("stores the file, line, side and the head commit, and reads them back; replies carry none", async () => {
    const head = (await prisma.prismPullRequest.findUniqueOrThrow({ where: { id: pr1 } })).headSha;
    const c = await createNote(writer, pr1, "on a line", null, at);
    if (!c.ok) throw new Error("setup");
    expect(await prisma.prismPrNote.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ path: "src/a.ts", line: 7, side: "R", commitSha: head });
    const r = await createNote(writer2, pr1, "a reply", c.id);
    if (!r.ok) throw new Error("setup");
    expect(await prisma.prismPrNote.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ path: null, line: null, side: null, commitSha: null });
    const t = (await loadNotes(viewer, pr1))!;
    expect(t.threads[0].location).toEqual({ path: "src/a.ts", line: 7, side: "R", commitSha: head });
    expect(t.threads[0].replies[0].location).toBeNull();
    expect(t.headSha).toBe(head);
  });
  it("a general comment has no location; two comments on the same line both stay", async () => {
    await createNote(writer, pr1, "general", null);
    await createNote(writer, pr1, "one", null, at);
    await createNote(writer2, pr1, "two", null, at);
    const threads = (await loadNotes(writer, pr1))!.threads;
    expect(threads.map((t) => t.location === null)).toEqual([true, false, false]);
  });
  it("refuses a bad location, and a location on a reply, and writes nothing", async () => {
    const c = await createNote(writer, pr1, "c", null);
    if (!c.ok) throw new Error("setup");
    for (const bad of [{ path: "", line: 1, side: "R" }, { path: "a", line: 0, side: "R" }, { path: "a", line: 1, side: "Z" }, "src/a.ts", 7]) expect(await createNote(writer, pr1, "x", null, bad), JSON.stringify(bad)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await createNote(writer, pr1, "x", c.id, at)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await prisma.prismPrNote.count()).toBe(1);
  });
  it("needs the same right as any comment: a viewer or someone without the capability cannot comment on a line", async () => {
    for (const who of [viewer, noCap]) expect(await createNote(who, pr1, "x", null, at), who.name).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await createNote(outsider, pr1, "x", null, at)).toMatchObject({ ok: false, reason: "not_found" });
  });
  it("the database itself refuses a half-set location or a location on a reply", async () => {
    const c = await createNote(writer, pr1, "c", null);
    if (!c.ok) throw new Error("setup");
    const raw = (data: Record<string, unknown>) => prisma.prismPrNote.create({ data: { pullRequestId: pr1, authorId: writer.id, body: "x", ...data } as never });
    await expect(raw({ path: "a" })).rejects.toThrow();
    await expect(raw({ path: "a", line: 1 })).rejects.toThrow();
    await expect(raw({ path: "a", line: 0, side: "R" })).rejects.toThrow();
    await expect(raw({ path: "a", line: 1, side: "X" })).rejects.toThrow();
    await expect(raw({ path: "a", line: 1, side: "R", parentId: c.id })).rejects.toThrow();
    await expect(raw({ path: "a", line: 1, side: "L" })).resolves.toBeTruthy();
  });
  it("is audited with pull request, file and line but never the text", async () => {
    await createNote(writer, pr1, "LINE-TEXT-NEVER-IN-AUDIT", null, at);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "prism.note_created" } });
    expect(row.details).toContain("src/a.ts");
    expect(JSON.stringify(row)).not.toMatch(/NEVER-IN-AUDIT|SECRET-TITLE/);
  });
});

const notif = (userId: number) => prisma.prismNotification.findMany({ where: { userId }, orderBy: { id: "asc" } });

describe("@mentions and the bell", () => {
  it("notifies each person named by @Name once, never the author, and records who was mentioned", async () => {
    const c = await createNote(writer, pr1, "please look @Writertwo and @Viewer, also @Writertwo again, and @Writer myself", null);
    if (!c.ok) throw new Error("setup");
    expect((await notif(writer2.id)).map((n) => [n.kind, n.noteId, n.actorId, n.readAt])).toEqual([["mention", c.id, writer.id, null]]);
    expect((await notif(viewer.id)).map((n) => n.kind)).toEqual(["mention"]);
    expect(await notif(writer.id)).toEqual([]); // not the author
    expect((await prisma.prismPrNoteMention.findMany({ where: { noteId: c.id } })).map((m) => m.userId).sort()).toEqual([writer2.id, viewer.id].sort());
    expect((await loadNotes(writer, pr1))!.threads[0].mentions.map((p) => p.name).sort()).toEqual(["Viewer", "Writertwo"]);
  });
  it("the longest name wins: '@Writertwo' is Writertwo, not Writer, and '@Writer' alone is Writer", async () => {
    await createNote(writer2, pr1, "@Writertwo is me, @Writer is you", null);
    expect(await notif(writer2.id)).toEqual([]);
    expect(await notif(writer.id)).toHaveLength(1);
    await prisma.prismNotification.deleteMany();
    await createNote(writer, pr1, "@Writertwo", null);
    expect((await notif(writer2.id)).length).toBe(1);
    expect(await notif(writer.id)).toEqual([]);
  });
  it("never notifies someone who cannot open the pull request: no grant, revoked grant, inactive account, or no PRISM capability", async () => {
    const noPrism = await mkUser("Noprism", ["prism_comment"]); // grant but not prism_access
    const gone = await mkUser("Revoked", ["prism_access"]);
    const inactive = await mkUser("Inactive", ["prism_access"]);
    for (const u of [noPrism, gone, inactive]) await grant(u.id, A, "viewer");
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: gone.id }, data: { revokedAt: new Date() } });
    await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });
    await createNote(writer, pr1, "@Outsider @Noprism @Revoked @Inactive @Nobody", null);
    for (const u of [outsider, noPrism, gone, inactive]) expect(await notif(u.id), u.name).toEqual([]);
    expect(await prisma.prismPrNoteMention.count()).toBe(0);
    expect((await loadNotes(writer, pr1))!.people.map((p) => p.name).sort()).toEqual(["Nocap", "Viewer", "Writertwo"]); // the picker offers the same, minus me
  });
  it("a name two accounts share is not mentionable (nobody is guessed)", async () => {
    const twin = await prisma.user.create({ data: { name: "Viewer", email: `prism-note-${tag}-viewer-twin@test.local`, role: "user", extraPermissions: JSON.stringify(["prism_access"]) } });
    await grant(twin.id, A, "viewer");
    await createNote(writer, pr1, "@Viewer", null);
    expect(await prisma.prismNotification.count()).toBe(0);
  });
  it("a line comment's notification points at the Files tab, and shows who, where and the start of the comment", async () => {
    await createNote(writer, pr1, "**check** this @Writertwo", null, { path: "src/a.ts", line: 4, side: "R" });
    const list = await listNotifications(writer2);
    expect(list.unread).toBe(1);
    expect(list.items[0]).toMatchObject({ kind: "mention", read: false, actor: "Writer", onFiles: true, excerpt: "check this @Writertwo", pullRequest: { id: pr1, number: 1, repository: "allofresh/alpha" } });
  });
  it("a reply tells the author of the comment replied to; no one is told twice, and you are never told about your own reply", async () => {
    const c = await createNote(writer, pr1, "question", null);
    if (!c.ok) throw new Error("setup");
    await createNote(writer2, pr1, "answer", c.id);
    expect((await notif(writer.id)).map((n) => n.kind)).toEqual(["reply"]);
    await createNote(writer, pr1, "thanks", c.id); // replying to my own comment: nobody new to tell
    expect(await notif(writer.id)).toHaveLength(1);
    await createNote(writer2, pr1, "also @Writer", c.id); // mentioned AND the parent's author: one notification, the mention
    expect((await notif(writer.id)).map((n) => n.kind)).toEqual(["reply", "mention"]);
  });
  it("an edit tells only people newly mentioned; people no longer named stop being listed, what they were told stays", async () => {
    const c = await createNote(writer, pr1, "hi @Writertwo", null);
    if (!c.ok) throw new Error("setup");
    await editNote(writer, pr1, c.id, "hi @Writertwo and @Viewer");
    expect(await notif(writer2.id)).toHaveLength(1); // not told again
    expect(await notif(viewer.id)).toHaveLength(1); // newly mentioned
    await editNote(writer, pr1, c.id, "hi @Viewer only");
    expect((await prisma.prismPrNoteMention.findMany({ where: { noteId: c.id } })).map((m) => m.userId)).toEqual([viewer.id]);
    expect(await notif(writer2.id)).toHaveLength(1);
    await editNote(writer, pr1, c.id, "hi @Writertwo @Viewer"); // mentioned again: told again, because they were no longer mentioned
    expect(await notif(writer2.id)).toHaveLength(2);
    expect(await notif(viewer.id)).toHaveLength(1);
  });
  it("a refused comment notifies no one", async () => {
    await createNote(noCap, pr1, "@Writer", null);
    await createNote(writer, pr1, "   ", null);
    expect(await prisma.prismNotification.count()).toBe(0);
  });
  it("the bell lists only MY notifications, newest first, and counts only unread ones", async () => {
    await createNote(writer, pr1, "@Writertwo one", null);
    await createNote(writer, pr2, "@Writertwo two", null);
    await createNote(writer, pr1, "@Viewer not for writer2", null);
    const l = await listNotifications(writer2);
    expect(l.items.map((i) => i.excerpt)).toEqual(["@Writertwo two", "@Writertwo one"]);
    expect(l.unread).toBe(2);
    expect((await listNotifications(viewer)).unread).toBe(1);
  });
  it("mark read changes only mine, by id or all, and is idempotent", async () => {
    await createNote(writer, pr1, "@Writertwo @Viewer", null);
    const mine = (await notif(writer2.id))[0].id;
    const theirs = (await notif(viewer.id))[0].id;
    expect(await markNotificationsRead(writer2, { ids: [theirs] })).toBe(0); // someone else's id: ignored
    expect((await listNotifications(viewer)).unread).toBe(1);
    expect(await markNotificationsRead(writer2, { ids: [mine] })).toBe(1);
    expect(await markNotificationsRead(writer2, { ids: [mine] })).toBe(0);
    expect(await listNotifications(writer2)).toMatchObject({ unread: 0, items: [{ read: true }] });
    expect(await markNotificationsRead(viewer, { all: true })).toBe(1);
  });
  it("losing access to the repository hides its notifications and leaves them out of the count; regaining it brings them back", async () => {
    await createNote(writer, pr1, "@Viewer secret plans", null);
    expect((await listNotifications(viewer)).unread).toBe(1);
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: viewer.id }, data: { revokedAt: new Date() } });
    expect(await listNotifications(viewer)).toEqual({ unread: 0, items: [] });
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: viewer.id }, data: { revokedAt: null } });
    expect((await listNotifications(viewer)).items).toHaveLength(1);
  });
  it("a deleted comment shows no text in the bell, and the notification goes when the pull request is removed", async () => {
    const c = await createNote(writer, pr1, "@Viewer words nobody should see later", null);
    if (!c.ok) throw new Error("setup");
    await deleteNote(writer, pr1, c.id);
    expect((await listNotifications(viewer)).items[0].excerpt).toBeNull();
    await removePullRequest(A, 1);
    expect(await prisma.prismNotification.count()).toBe(0);
  });
  it("does not put the comment text or the names in the audit log", async () => {
    await createNote(writer, pr1, "TEXT-NEVER-IN-AUDIT @Writertwo", null);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "prism.note_created" } });
    expect(row.details).toContain('"mentioned":1');
    expect(JSON.stringify(row)).not.toMatch(/NEVER-IN-AUDIT|Writertwo/);
  });
});

describe("audit, synchronisation and removal", () => {
  it("audits create, edit and delete with ids only, never the text", async () => {
    const c = await createNote(writer, pr1, "TEXT-NEVER-IN-AUDIT", null);
    if (!c.ok) throw new Error("setup");
    await editNote(writer, pr1, c.id, "EDITED-NEVER-IN-AUDIT");
    await deleteNote(writer, pr1, c.id);
    for (const a of ["prism.note_created", "prism.note_edited", "prism.note_deleted"]) expect(await prisma.auditLog.count({ where: { action: a } }), a).toBe(1);
    const rows = await prisma.auditLog.findMany({ where: { action: { startsWith: "prism.note" } } });
    expect(JSON.stringify(rows)).not.toMatch(/NEVER-IN-AUDIT|SECRET-TITLE/);
    expect(rows[0]).toMatchObject({ userId: writer.id, category: "security", resourceType: "prism_pull_request", resourceId: String(pr1) });
  });
  it("survives a re-sync of the pull request, and goes with it when the pull request is removed", async () => {
    await createNote(writer, pr1, "stays", null);
    await upsertPullRequest(A, mapPullRequest(pr(1, { title: "renamed on GitHub", updatedAt: iso(0) }))!);
    expect((await loadNotes(writer, pr1))!.threads.map((t) => t.body)).toEqual(["stays"]);
    await removePullRequest(A, 1);
    expect(await prisma.prismPrNote.count()).toBe(0);
  });
});
