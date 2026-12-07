import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readableRepositoryIds } from "../scope";

// The bell. A person is told when they are @mentioned in a dashboard comment or when someone replies to their comment. A row holds no text: the excerpt is
// read from the comment when the list is built, and only for a pull request the person can STILL open (a revoked grant, a disabled repository or a removed pull
// request hides the notification and leaves it out of the count, exactly as it hides the pull request).

export type NotificationKind = "mention" | "reply";
export type NotificationItem = {
  id: number;
  kind: NotificationKind;
  read: boolean;
  createdAt: string;
  actor: string | null;
  pullRequest: { id: number; number: number; title: string; repository: string };
  noteId: number;
  /** the comment is on a diff line, so the link goes to the Files tab */
  onFiles: boolean;
  /** the start of the comment as plain text, or null when it was deleted */
  excerpt: string | null;
};
export type NotificationList = { unread: number; items: NotificationItem[] };

const LIST_LIMIT = 30;
const EXCERPT = 140;

/** The comment's start as one line of plain text: Markdown marks and runs of spaces removed, cut with an ellipsis. */
export function excerptOf(body: string): string {
  const flat = body.replace(/```[\s\S]*?```/g, " code ").replace(/[`*_~>#]+/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT ? `${flat.slice(0, EXCERPT - 1).trimEnd()}…` : flat;
}

export async function listNotifications(actor: Pick<User, "id">): Promise<NotificationList> {
  const repoIds = await readableRepositoryIds(actor.id);
  if (repoIds.length === 0) return { unread: 0, items: [] };
  const where = { userId: actor.id, pullRequest: { repositoryId: { in: repoIds } } };
  const [unread, rows] = await Promise.all([
    prisma.prismNotification.count({ where: { ...where, readAt: null } }),
    prisma.prismNotification.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: LIST_LIMIT,
      select: {
        id: true, kind: true, readAt: true, createdAt: true, noteId: true,
        actor: { select: { name: true } },
        pullRequest: { select: { id: true, number: true, title: true, repository: { select: { fullName: true } } } },
        note: { select: { body: true, path: true, deletedAt: true } },
      },
    }),
  ]);
  return {
    unread,
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind === "reply" ? "reply" : "mention",
      read: r.readAt !== null,
      createdAt: r.createdAt.toISOString(),
      actor: r.actor?.name ?? null,
      pullRequest: { id: r.pullRequest.id, number: r.pullRequest.number, title: r.pullRequest.title, repository: r.pullRequest.repository.fullName },
      noteId: r.noteId,
      onFiles: r.note.path !== null,
      excerpt: r.note.deletedAt ? null : excerptOf(r.note.body),
    })),
  };
}

/** Mark some of MY notifications (`ids`) or all of them as read. Other people's ids are ignored. Returns how many changed. */
export async function markNotificationsRead(actor: Pick<User, "id">, which: { ids: number[] } | { all: true }): Promise<number> {
  const where = "all" in which ? { userId: actor.id, readAt: null } : { userId: actor.id, readAt: null, id: { in: which.ids.slice(0, 200) } };
  return (await prisma.prismNotification.updateMany({ where, data: { readAt: new Date() } })).count;
}
