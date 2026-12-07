"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NotificationItem, NotificationList } from "@/lib/prism/pulls/notifications";
import { timeAgo } from "./pulls/format";

const POLL_MS = 60_000;

/** Where a notification leads: the comment itself, on the Files tab when it is on a diff line. */
export function notificationHref(n: Pick<NotificationItem, "pullRequest" | "onFiles" | "noteId">): string {
  return `/prism/pull-requests/${n.pullRequest.id}${n.onFiles ? "/files" : ""}#note-${n.noteId}`;
}
const WHAT: Record<NotificationItem["kind"], string> = { mention: "mentioned you in", reply: "replied to your comment in" };

/**
 * The bell in the sidebar: how many things are waiting for me (someone @mentioned me in a dashboard comment, or replied to mine), and a list to open them.
 * It asks the server every minute and when the tab comes back; it hides itself if PRISM is off or I may not use it. Opening an item marks it read.
 */
export default function NotificationBell({ align = "right" }: { align?: "left" | "right" } = {}) {
  const [data, setData] = useState<NotificationList | null>(null);
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(0); // when the list was fetched: "x minutes ago" is measured from it, so rendering stays pure
  const box = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/prism/notifications", { cache: "no-store" });
      if (res.status === 401 || res.status === 403 || res.status === 404) return setGone(true);
      if (!res.ok) return;
      const b = (await res.json()) as NotificationList;
      setData({ unread: b.unread, items: b.items });
      setNow(Date.now());
    } catch {
      /* offline: keep what is shown */
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0); // not in the effect body itself: the first answer sets state
    const t = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    // The panel is portalled to <body> (so no ancestor's overflow or stacking context can clip or cover it) and placed from the button's rectangle.
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(352, window.innerWidth - 32);
      const left = align === "left" ? r.left : r.right - w;
      setPos({ top: r.bottom + 8, left: Math.max(16, Math.min(left, window.innerWidth - w - 16)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open, align]);

  if (gone) return null;
  const unread = data?.unread ?? 0;

  async function markRead(body: { ids: number[] } | { all: true }) {
    setData((d) => (d ? { unread: "all" in body ? 0 : Math.max(0, d.unread - d.items.filter((i) => !i.read && body.ids.includes(i.id)).length), items: d.items.map((i) => ("all" in body || body.ids.includes(i.id) ? { ...i, read: true } : i)) } : d));
    try {
      await fetch("/api/prism/notifications/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
    } catch {
      void load();
    }
  }

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => { setOpen((o) => !o); if (!open) void load(); }} aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} aria-expanded={open} aria-haspopup="true"
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <Bell size={18} aria-hidden="true" />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute right-0.5 top-0.5 flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-4 text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && pos && createPortal(
        <div ref={panel} role="region" aria-label="Notifications" style={{ top: pos.top, left: pos.left }} className="fixed z-[2147483000] w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
            <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
            <button type="button" onClick={() => void markRead({ all: true })} disabled={unread === 0} className="text-xs font-medium text-indigo-700 hover:underline disabled:text-slate-400 disabled:no-underline">
              Mark all as read
            </button>
          </div>
          {!data || data.items.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-slate-500">{data ? "Nothing yet. You are told here when someone mentions you or replies to your comment." : "Loading…"}</p>
          ) : (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-auto">
              {data.items.map((n) => (
                <li key={n.id}>
                  <Link href={notificationHref(n)} onClick={() => { setOpen(false); if (!n.read) void markRead({ ids: [n.id] }); }}
                    className={`block px-4 py-2.5 text-sm hover:bg-slate-50 focus:outline-none focus-visible:bg-slate-50 ${n.read ? "" : "bg-indigo-50/50"}`}>
                    <p className="text-slate-800">
                      {!n.read && <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-indigo-600 align-middle" aria-label="unread" />}
                      <span className="font-medium">{n.actor ?? "Someone"}</span> {WHAT[n.kind]} <span className="font-medium">{n.pullRequest.repository}#{n.pullRequest.number}</span>
                    </p>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{n.pullRequest.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{n.excerpt ?? <em>This comment was deleted.</em>}</p>
                    <p className="mt-0.5 text-xs text-slate-400">{timeAgo(n.createdAt, now)}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
