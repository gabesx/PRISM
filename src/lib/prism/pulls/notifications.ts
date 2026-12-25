import type { Prisma, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readableRepositoryIds } from "../scope";

// Notifications: the bell and the page behind it. A person is told when they are @mentioned in a dashboard comment, when someone replies to their comment, and when something happens to a pull request
// that concerns them (they were set as its executor, their review was requested, checks failed on their own): those have no comment, and the ones that come
// from synchronisation have no actor either. A row holds no text: the excerpt is read from the comment when the list is built, and only for a pull request the person can STILL open (a revoked grant, a disabled repository or a removed pull
// request hides the notification and leaves it out of the count, exactly as it hides the pull request).

export const NOTIFICATION_KINDS = ["mention", "reply", "executor", "review_requested", "checks_failed"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type NotificationItem = {
  id: number;
  kind: NotificationKind;
  read: boolean;
  createdAt: string;
  /** who did it; null when it came from GitHub, or the account is gone */
  actor: string | null;
  pullRequest: { id: number; number: number; title: string; repository: string };
  /** the dashboard comment it is about, or null when it is about the pull request itself */
  noteId: number | null;
  /** the comment is on a diff line, so the link goes to the Files tab */
  onFiles: boolean;
  /** the start of the comment as plain text, or null when it was deleted or there is no comment */
  excerpt: string | null;
};
export type NotificationList = { unread: number; items: NotificationItem[] };

export type NotificationPage = NotificationList & { total: number; page: number; pages: number };

const LIST_LIMIT = 30;
export const PAGE_SIZE = 25;
const EXCERPT = 140;

/** `_emphasis_`, but not the underscores inside a name such as foo_bar (Markdown does not read those as emphasis either). */
const UNDERSCORE_EMPHASIS = /(?<![\p{L}\p{N}_])(_{1,3})(\S(?:.*?\S)?)\1(?![\p{L}\p{N}_])/gu;

/** The comment's start as one line of plain text: Markdown marks and runs of spaces removed, cut with an ellipsis. */
export function excerptOf(body: string): string {
  const flat = body.replace(/```[\s\S]*?```/g, " code ").replace(/[`*~>#]+/g, "").replace(UNDERSCORE_EMPHASIS, "$2").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT ? `${flat.slice(0, EXCERPT - 1).trimEnd()}…` : flat;
}

/** My notifications that the list can show. The count, the list and "mark all as read" share it, so they always speak about the same rows. */
const visibleTo = (userId: number, repoIds: number[]) => ({ userId, kind: { in: [...NOTIFICATION_KINDS] }, pullRequest: { repositoryId: { in: repoIds } } });

const ORDER = [{ createdAt: "desc" as const }, { id: "desc" as const }];
const SELECT = {
  id: true, kind: true, readAt: true, createdAt: true, noteId: true,
  actor: { select: { name: true } },
  pullRequest: { select: { id: true, number: true, title: true, repository: { select: { fullName: true } } } },
  note: { select: { body: true, path: true, deletedAt: true } },
} satisfies Prisma.PrismNotificationSelect;

const toItem = (r: Prisma.PrismNotificationGetPayload<{ select: typeof SELECT }>): NotificationItem => ({
  id: r.id,
  kind: r.kind as NotificationKind,
  read: r.readAt !== null,
  createdAt: r.createdAt.toISOString(),
  actor: r.actor?.name ?? null,
  pullRequest: { id: r.pullRequest.id, number: r.pullRequest.number, title: r.pullRequest.title, repository: r.pullRequest.repository.fullName },
  noteId: r.noteId,
  onFiles: r.note !== null && r.note.path !== null,
  excerpt: !r.note || r.note.deletedAt ? null : excerptOf(r.note.body),
});

/** The bell: the latest ones, and how many are unread in all. */
export async function listNotifications(actor: Pick<User, "id">): Promise<NotificationList> {
  const repoIds = await readableRepositoryIds(actor.id);
  if (repoIds.length === 0) return { unread: 0, items: [] };
  const where = visibleTo(actor.id, repoIds);
  const [unread, rows] = await Promise.all([
    prisma.prismNotification.count({ where: { ...where, readAt: null } }),
    prisma.prismNotification.findMany({ where, orderBy: ORDER, take: LIST_LIMIT, select: SELECT }),
  ]);
  return { unread, items: rows.map(toItem) };
}

/** The notifications page: all of mine, or only the unread ones, a page at a time. A page past the end is the last one (marking things read shortens the unread list). */
export async function notificationPage(actor: Pick<User, "id">, { unreadOnly, page }: { unreadOnly: boolean; page: number }): Promise<NotificationPage> {
  const visible = visibleTo(actor.id, await readableRepositoryIds(actor.id));
  const where = unreadOnly ? { ...visible, readAt: null } : visible;
  const [unread, total] = await Promise.all([prisma.prismNotification.count({ where: { ...visible, readAt: null } }), prisma.prismNotification.count({ where })]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, page), pages);
  const rows = await prisma.prismNotification.findMany({ where, orderBy: ORDER, skip: (at - 1) * PAGE_SIZE, take: PAGE_SIZE, select: SELECT });
  return { unread, total, page: at, pages, items: rows.map(toItem) };
}

/** Mark some of MY notifications (`ids`), or all the ones I can see, as read. A hidden one stays unread, in case it can be seen again. Other people's ids are ignored. Returns how many changed. */
export async function markNotificationsRead(actor: Pick<User, "id">, which: { ids: number[] } | { all: true }): Promise<number> {
  const mine = "all" in which ? visibleTo(actor.id, await readableRepositoryIds(actor.id)) : { userId: actor.id, id: { in: which.ids.slice(0, 200) } };
  return (await prisma.prismNotification.updateMany({ where: { ...mine, readAt: null }, data: { readAt: new Date() } })).count;
}
