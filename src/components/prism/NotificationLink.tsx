import Link from "next/link";
import type { NotificationItem } from "@/lib/prism/pulls/notifications";
import { timeAgo } from "@/lib/prism/time";

/** Where a notification leads: the comment itself (on the Files tab when it is on a diff line), else the part of the pull request it is about. */
export function notificationHref(n: Pick<NotificationItem, "kind" | "pullRequest" | "onFiles" | "noteId">): string {
  const base = `/prism/pull-requests/${n.pullRequest.id}`;
  if (n.noteId !== null) return `${base}${n.onFiles ? "/files" : ""}#note-${n.noteId}`;
  return n.kind === "checks_failed" ? `${base}/checks` : base;
}

/** The sentence before the pull request's name. The last two come from GitHub: nobody in PRISM did them, so nobody is named. */
export function notificationText(n: Pick<NotificationItem, "kind" | "actor">): { who: string | null; what: string } {
  const who = n.actor ?? "Someone";
  switch (n.kind) {
    case "mention": return { who, what: "mentioned you in" };
    case "reply": return { who, what: "replied to your comment in" };
    case "executor": return { who, what: "set you as the person who did" };
    case "review_requested": return { who: null, what: "Your review was requested on" };
    case "checks_failed": return { who: null, what: "Checks failed on your pull request" };
  }
}

/** One notification, as the bell and the notifications page both show it: what happened, where, the start of the comment, and when. */
export default function NotificationLink({ n, now, onOpen }: { n: NotificationItem; now: number; onOpen: () => void }) {
  const { who, what } = notificationText(n);
  return (
    <Link href={notificationHref(n)} onClick={onOpen} className={`block px-4 py-2.5 text-sm hover:bg-slate-50 focus:outline-none focus-visible:bg-slate-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${n.read ? "" : "bg-indigo-50/50"}`}>
      <p className="text-slate-800">
        {!n.read && <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-indigo-600 align-middle"><span className="sr-only">Unread: </span></span>}
        {who && <span className="font-medium">{who} </span>}{what} <span className="font-medium">{n.pullRequest.repository}#{n.pullRequest.number}</span>
      </p>
      <p className="mt-0.5 truncate text-xs text-slate-500">{n.pullRequest.title}</p>
      {n.noteId !== null && <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{n.excerpt ?? <em>This comment was deleted.</em>}</p>}
      <p className="mt-0.5 text-xs text-slate-500">{timeAgo(n.createdAt, now)}</p>
    </Link>
  );
}
