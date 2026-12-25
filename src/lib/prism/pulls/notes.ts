import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { hasCapability } from "../access";
import { grantLevelFor, grantedUsers } from "../scope";
import { mentionedPeople, type Person } from "./mentions";

// Dashboard comments on a pull request: a comment and its one-level replies that live ONLY in this dashboard. Nothing is sent to GitHub and synchronisation
// never touches them. They are tied to the internal pull request id (prism_pull_requests.id, the id in /prism/pull-requests/{id}).
//
// Who may do what (the same two-part rule as the rest of PRISM, default deny):
//   * read     anyone who may open the pull request (an active grant on its repository),
//   * write    the capability prism_comment AND a `commenter` grant on that repository,
//   * edit     the author of the note, while they can still write,
//   * resolve  anyone who may write (and reopen): it closes a conversation, it is not a claim on someone's text,
//   * delete   the author of the note (soft: the row stays so replies keep their place, the text is erased).
// A pull request the actor may not open is "not_found", exactly like one that does not exist.

export const MAX_NOTE_LENGTH = 10_000;

/** Where a top-level comment sits in the diff: file, line and side (L = the old/removed line, R = the new or unchanged line), at the head commit it was written on. */
export type NoteLocation = { path: string; line: number; side: "L" | "R"; commitSha: string | null };

export type NoteView = {
  id: number;
  /** the people this comment @mentions (who could still open the pull request when it was written or edited) */
  mentions: Person[];
  parentId: number | null;
  /** null for a general comment and for every reply */
  location: NoteLocation | null;
  author: { id: number; name: string } | null;
  /** null once deleted */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  mine: boolean;
};
/** `resolved` is null while the thread is open; `by` is null when that account is gone. */
export type NoteThread = NoteView & { resolved: { at: string; by: string | null } | null; replies: NoteView[] };
export type NotesView = { canComment: boolean; threads: NoteThread[]; total: number; headSha: string | null; /** who can be @mentioned here (empty for a reader) */ people: Person[] };

/** A location from a request: a file path, a positive line, a side and, when the writer's page knew it, the head commit it showed. Returns the clean value or a message. */
export function checkLocation(raw: unknown): { ok: true; location: NoteLocation } | { ok: false; message: string } {
  const bad = { ok: false, message: "That line is not valid." } as const;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad;
  const { path, line, side, commitSha = null } = raw as Record<string, unknown>;
  if (typeof path !== "string" || path === "" || path.length > 1024 || /[\u0000-\u001f\u007f]/.test(path)) return bad;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1 || line > 10_000_000) return bad;
  if (side !== "L" && side !== "R") return bad;
  if (commitSha !== null && (typeof commitSha !== "string" || !/^[0-9a-f]{40,64}$/i.test(commitSha))) return bad;
  return { ok: true, location: { path, line, side, commitSha } };
}

type Actor = Pick<User, "id" | "role">;

/** Who can be @mentioned on a pull request of this repository: active accounts with an active grant AND the right to open PRISM. */
async function mentionable(repositoryId: number): Promise<Person[]> {
  return (await grantedUsers(repositoryId)).filter((u) => hasCapability(u, "prism_access")).map((u) => ({ id: u.id, name: u.name })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

async function access(actor: Actor, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const pr = await prisma.prismPullRequest.findUnique({ where: { id }, select: { id: true, number: true, headSha: true, repository: { select: { id: true, fullName: true } } } });
  if (!pr) return null;
  const level = await grantLevelFor(actor.id, pr.repository.id);
  if (level === null) return null;
  return { pr, canComment: level === "commenter" && hasCapability(actor, "prism_comment") };
}

/** Clean a submitted text: a string, trimmed, 1 to MAX_NOTE_LENGTH characters. Returns the text or a message. */
export function checkNoteBody(raw: unknown): { ok: true; body: string } | { ok: false; message: string } {
  if (typeof raw !== "string") return { ok: false, message: "Write a comment first." };
  const body = raw.replace(/\r\n?/g, "\n").trim();
  if (body === "") return { ok: false, message: "Write a comment first." };
  if (body.length > MAX_NOTE_LENGTH) return { ok: false, message: `A comment can be at most ${MAX_NOTE_LENGTH.toLocaleString("en-US")} characters.` };
  return { ok: true, body };
}

/** The comments of a pull request as threads (oldest first, replies oldest first), or null when the actor may not open it. */
export async function loadNotes(actor: Actor, id: number): Promise<NotesView | null> {
  const a = await access(actor, id);
  if (!a) return null;
  const rows = await prisma.prismPrNote.findMany({
    where: { pullRequestId: id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 2000,
    select: { id: true, parentId: true, mentions: { select: { user: { select: { id: true, name: true } } } }, path: true, line: true, side: true, commitSha: true, body: true, createdAt: true, editedAt: true, deletedAt: true, resolvedAt: true, resolvedBy: { select: { name: true } }, author: { select: { id: true, name: true } } },
  });
  const view = (r: (typeof rows)[number]): NoteView => ({
    id: r.id,
    parentId: r.parentId,
    mentions: r.mentions.map((m) => m.user),
    location: r.path !== null && r.line !== null && (r.side === "L" || r.side === "R") ? { path: r.path, line: r.line, side: r.side, commitSha: r.commitSha } : null,
    author: r.author,
    body: r.deletedAt ? null : r.body,
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt?.toISOString() ?? null,
    deleted: r.deletedAt !== null,
    mine: r.author?.id === actor.id,
  });
  const top = rows.filter((r) => r.parentId === null);
  const threads = top.map((t) => ({ ...view(t), resolved: t.resolvedAt ? { at: t.resolvedAt.toISOString(), by: t.resolvedBy?.name ?? null } : null, replies: rows.filter((r) => r.parentId === t.id).map(view) }));
  // A deleted note with no replies has nothing left to show: leave it out rather than a bare tombstone.
  const kept = threads.filter((t) => !t.deleted || t.replies.length > 0);
  const people = a.canComment ? (await mentionable(a.pr.repository.id)).filter((p) => p.id !== actor.id) : [];
  return { canComment: a.canComment, threads: kept, total: rows.filter((r) => r.deletedAt === null).length, headSha: a.pr.headSha, people };
}

export type NoteResult =
  | { ok: true; id: number }
  | { ok: false; reason: "not_found" | "forbidden" | "invalid"; message: string };

const notFound: NoteResult = { ok: false, reason: "not_found", message: "Not found." };
const forbidden: NoteResult = { ok: false, reason: "forbidden", message: "You can read this pull request but not comment on it." };

/**
 * Add a comment, or a reply when `parentId` is given (a reply goes under a top-level comment that still exists, never under another reply). A top-level
 * comment may carry a `location` (a line in the diff); a reply never does, it follows its parent. The commit kept with a line is the one the writer was looking
 * at, not the head at the moment of saving: a push in between would otherwise make the comment look as if it were written on the new code.
 */
export async function createNote(actor: Actor, id: number, rawBody: unknown, parentId: number | null, rawLocation: unknown = null): Promise<NoteResult> {
  const a = await access(actor, id);
  if (!a) return notFound;
  if (!a.canComment) return forbidden;
  const checked = checkNoteBody(rawBody);
  if (!checked.ok) return { ok: false, reason: "invalid", message: checked.message };
  let where: NoteLocation | null = null;
  if (rawLocation !== null && rawLocation !== undefined) {
    if (parentId !== null) return { ok: false, reason: "invalid", message: "A reply goes where its comment is: it has no line of its own." };
    const loc = checkLocation(rawLocation);
    if (!loc.ok) return { ok: false, reason: "invalid", message: loc.message };
    where = loc.location;
  }
  if (parentId !== null) {
    const parent = await prisma.prismPrNote.findFirst({ where: { id: parentId, pullRequestId: id }, select: { parentId: true, deletedAt: true } });
    if (!parent) return { ok: false, reason: "invalid", message: "The comment you are replying to no longer exists." };
    if (parent.parentId !== null) return { ok: false, reason: "invalid", message: "Reply to the comment itself, not to another reply." };
    if (parent.deletedAt) return { ok: false, reason: "invalid", message: "The comment you are replying to was deleted." };
  }
  // Who is @mentioned: found here, in the saved text, among people who can open this pull request (never from the request, never the author themselves).
  const mentioned = mentionedPeople(checked.body, (await mentionable(a.pr.repository.id)).filter((p) => p.id !== actor.id));
  const note = await prisma.$transaction(async (tx) => {
    const n = await tx.prismPrNote.create({ data: { pullRequestId: id, parentId, authorId: actor.id, body: checked.body, ...(where ? { path: where.path, line: where.line, side: where.side, commitSha: where.commitSha ?? a.pr.headSha } : {}) }, select: { id: true } });
    if (mentioned.length > 0) await tx.prismPrNoteMention.createMany({ data: mentioned.map((p) => ({ noteId: n.id, userId: p.id })) });
    // Tell them: each mentioned person once, and the author of the comment being replied to (unless they are already told as mentioned, or it is the replier).
    const tell = new Map<number, "mention" | "reply">(mentioned.map((p) => [p.id, "mention" as const]));
    if (parentId !== null) {
      const parent = await tx.prismPrNote.findUnique({ where: { id: parentId }, select: { authorId: true } });
      if (parent?.authorId && parent.authorId !== actor.id && !tell.has(parent.authorId)) tell.set(parent.authorId, "reply");
    }
    if (tell.size > 0) await tx.prismNotification.createMany({ data: [...tell].map(([userId, kind]) => ({ userId, kind, pullRequestId: id, noteId: n.id, actorId: actor.id })) });
    // The audit row names the note and where it is (pull request, file and line), never its text.
    await recordSecurityEvent({ actorId: actor.id, action: "prism.note_created", resourceType: "prism_pull_request", resourceId: id, details: { repository: a.pr.repository.fullName, number: a.pr.number, noteId: n.id, reply: parentId !== null, mentioned: mentioned.length, ...(where ? { path: where.path, line: where.line, side: where.side } : {}) } }, tx);
    return n;
  });
  return { ok: true, id: note.id };
}

/** Change the text of your own comment or reply. */
export async function editNote(actor: Actor, id: number, noteId: number, rawBody: unknown): Promise<NoteResult> {
  const a = await access(actor, id);
  if (!a) return notFound;
  const note = await prisma.prismPrNote.findFirst({ where: { id: noteId, pullRequestId: id }, select: { id: true, authorId: true, body: true, deletedAt: true } });
  if (!note || note.deletedAt) return notFound;
  if (note.authorId !== actor.id) return { ok: false, reason: "forbidden", message: "You can only edit your own comments." };
  if (!a.canComment) return forbidden;
  const checked = checkNoteBody(rawBody);
  if (!checked.ok) return { ok: false, reason: "invalid", message: checked.message };
  if (checked.body === note.body) return { ok: true, id: note.id };
  const mentioned = mentionedPeople(checked.body, (await mentionable(a.pr.repository.id)).filter((p) => p.id !== actor.id));
  await prisma.$transaction(async (tx) => {
    // Conditional on "not deleted", so an edit can never revive a note deleted a moment ago.
    const done = await tx.prismPrNote.updateMany({ where: { id: note.id, deletedAt: null, authorId: actor.id }, data: { body: checked.body, editedAt: new Date() } });
    if (done.count === 1) {
      // Only people NEWLY mentioned are told; people no longer named stop being listed as mentioned (what they were already told stays).
      const before = new Set((await tx.prismPrNoteMention.findMany({ where: { noteId: note.id }, select: { userId: true } })).map((m) => m.userId));
      const now = new Set(mentioned.map((p) => p.id));
      const added = mentioned.filter((p) => !before.has(p.id));
      const removed = [...before].filter((u) => !now.has(u));
      if (removed.length > 0) await tx.prismPrNoteMention.deleteMany({ where: { noteId: note.id, userId: { in: removed } } });
      if (added.length > 0) {
        await tx.prismPrNoteMention.createMany({ data: added.map((p) => ({ noteId: note.id, userId: p.id })), skipDuplicates: true });
        await tx.prismNotification.createMany({ data: added.map((p) => ({ userId: p.id, kind: "mention", pullRequestId: id, noteId: note.id, actorId: actor.id })) });
      }
    }
    if (done.count === 1) await recordSecurityEvent({ actorId: actor.id, action: "prism.note_edited", resourceType: "prism_pull_request", resourceId: id, details: { repository: a.pr.repository.fullName, number: a.pr.number, noteId: note.id } }, tx);
  });
  return { ok: true, id: note.id };
}

/** Delete your own comment or reply. The text is erased; the row stays so replies under it keep their place. */
export async function deleteNote(actor: Actor, id: number, noteId: number): Promise<NoteResult> {
  const a = await access(actor, id);
  if (!a) return notFound;
  const note = await prisma.prismPrNote.findFirst({ where: { id: noteId, pullRequestId: id }, select: { id: true, authorId: true, deletedAt: true } });
  if (!note || note.deletedAt) return notFound;
  if (note.authorId !== actor.id) return { ok: false, reason: "forbidden", message: "You can only delete your own comments." };
  await prisma.$transaction(async (tx) => {
    const done = await tx.prismPrNote.updateMany({ where: { id: note.id, deletedAt: null, authorId: actor.id }, data: { body: "", deletedAt: new Date() } });
    if (done.count === 1) await recordSecurityEvent({ actorId: actor.id, action: "prism.note_deleted", resourceType: "prism_pull_request", resourceId: id, details: { repository: a.pr.repository.fullName, number: a.pr.number, noteId: note.id } }, tx);
  });
  return { ok: true, id: note.id };
}

/** Resolve a thread, or open it again, by its first comment. A reply is not a thread, and a deleted comment nobody answered is not shown, so neither can be resolved. */
export async function setNoteResolved(actor: Actor, id: number, noteId: number, resolved: boolean): Promise<NoteResult> {
  const a = await access(actor, id);
  if (!a) return notFound;
  const thread = { id: noteId, pullRequestId: id, parentId: null, OR: [{ deletedAt: null }, { replies: { some: { deletedAt: null } } }] };
  if (!(await prisma.prismPrNote.findFirst({ where: thread, select: { id: true } }))) return notFound;
  if (!a.canComment) return forbidden;
  await prisma.$transaction(async (tx) => {
    // Conditional on the other state, so doing it twice changes nothing and keeps who did it first.
    const done = await tx.prismPrNote.updateMany({ where: { ...thread, resolvedAt: resolved ? null : { not: null } }, data: resolved ? { resolvedAt: new Date(), resolvedById: actor.id } : { resolvedAt: null, resolvedById: null } });
    if (done.count === 1) await recordSecurityEvent({ actorId: actor.id, action: resolved ? "prism.note_resolved" : "prism.note_reopened", resourceType: "prism_pull_request", resourceId: id, details: { repository: a.pr.repository.fullName, number: a.pr.number, noteId } }, tx);
  });
  return { ok: true, id: noteId };
}
