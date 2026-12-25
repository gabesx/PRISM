"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { NotificationPage } from "@/lib/prism/pulls/notifications";
import { requestJson } from "./api";
import NotificationLink from "./NotificationLink";
import { NOTIFICATIONS_CHANGED } from "./notificationsChanged";
import { SETTINGS_BUTTON_CLASS } from "./SettingsUi";

const PATH = "/prism/notifications";
/** The address of a page of the list. The defaults (all, first page) are left out. */
export function centreHref(unreadOnly: boolean, page = 1): string {
  const s = new URLSearchParams();
  if (unreadOnly) s.set("filter", "unread");
  if (page > 1) s.set("page", String(page));
  return s.size ? `${PATH}?${s}` : PATH;
}

/** The list on /prism/notifications. The filter and the page are in the address; the server reads the rows again after a change. */
export default function NotificationCentre({ result, unreadOnly, now }: { result: NotificationPage; unreadOnly: boolean; now: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const section = useRef<HTMLElement | null>(null);
  const { items, unread, total, page, pages } = result;

  /** `next` takes the focus when it worked: the button that was pressed goes away with the unread mark. */
  async function markRead(body: { ids: number[] } | { all: true }, done: string, next: HTMLElement | null) {
    if (busy) return;
    setBusy(true);
    const r = await requestJson("/api/prism/notifications/read", { method: "POST", body, fallback: "Could not mark as read." });
    setNotice(r.ok ? done : r.message);
    if (r.ok) {
      next?.focus();
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
      router.refresh();
    }
    setBusy(false);
  }
  /** Opening one marks it read. The page is being left, so nothing here is updated and a failure only leaves it unread. */
  const opened = (id: number) => void requestJson("/api/prism/notifications/read", { method: "POST", body: { ids: [id] }, keepalive: true }).then(() => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED)));
  /** The next "Mark as read" button after this one, else the one before, else the list. */
  function neighbour(button: HTMLElement): HTMLElement | null {
    const all = [...(section.current?.querySelectorAll<HTMLElement>("[data-mark-read]") ?? [])];
    const i = all.indexOf(button);
    return all[i + 1] ?? all[i - 1] ?? section.current;
  }

  const tab = (on: boolean) => `flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "border-indigo-600 font-medium text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"}`;
  return (
    <>
      <p role="status" className="min-h-5 text-sm text-slate-700">{notice}</p>
      <section ref={section} tabIndex={-1} aria-label="Notifications" className="outline-none overflow-hidden rounded-xl bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-2">
          <nav aria-label="Filter" className="flex">
            <Link href={centreHref(false)} aria-current={unreadOnly ? undefined : "page"} className={tab(!unreadOnly)}>All</Link>
            <Link href={centreHref(true)} aria-current={unreadOnly ? "page" : undefined} className={tab(unreadOnly)}>
              Unread <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{unread}</span>
            </Link>
          </nav>
          <button type="button" className={`my-1.5 ${SETTINGS_BUTTON_CLASS}`} disabled={unread === 0} onClick={() => void markRead({ all: true }, "All marked as read.", section.current)}>Mark all as read</button>
        </div>
        {items.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-500">{unreadOnly ? "Nothing unread." : "Nothing yet. You are told here when someone mentions you, replies to your comment or needs you on a pull request."}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((n) => (
              <li key={n.id} className="flex items-stretch">
                <div className="min-w-0 flex-1"><NotificationLink n={n} now={now} onOpen={() => { if (!n.read) opened(n.id); }} /></div>
                {!n.read && (
                  <button type="button" data-mark-read onClick={(e) => void markRead({ ids: [n.id] }, "Marked as read.", neighbour(e.currentTarget))} aria-label={`Mark as read: ${n.pullRequest.repository}#${n.pullRequest.number}, ${n.pullRequest.title}`}
                    className="shrink-0 px-4 text-xs font-medium text-indigo-700 hover:bg-slate-50 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
                    Mark as read
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {pages > 1 && (
          <nav aria-label="Pagination" className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
            <span>Page {page} of {pages} · {total} notifications</span>
            <span className="flex gap-2">
              {page > 1 && <Link className={SETTINGS_BUTTON_CLASS} href={centreHref(unreadOnly, page - 1)} rel="prev">Previous</Link>}
              {page < pages && <Link className={SETTINGS_BUTTON_CLASS} href={centreHref(unreadOnly, page + 1)} rel="next">Next</Link>}
            </span>
          </nav>
        )}
      </section>
    </>
  );
}
