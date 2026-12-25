"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationList } from "@/lib/prism/pulls/notifications";
import { requestJson } from "./api";
import NotificationLink from "./NotificationLink";
import { NOTIFICATIONS_CHANGED } from "./notificationsChanged";
import { placeBelow } from "./popoverPlacement";
import SidebarPopover from "./SidebarPopover";

const POLL_MS = 60_000;

/**
 * The bell in the sidebar: how many things are waiting for me (see lib/prism/pulls/notifications.ts for what I am told about), and a list to open them.
 * It asks the server every minute and when the tab comes back; it hides itself while PRISM is off or I may not use it, and comes back when that changes. Opening an item marks it read.
 */
export default function NotificationBell({ align = "right" }: { align?: "left" | "right" } = {}) {
  const [data, setData] = useState<NotificationList | null>(null);
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(0); // when the list was fetched: "x minutes ago" is measured from it, so rendering stays pure
  const button = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    const r = await requestJson<NotificationList>("/api/prism/notifications");
    if (r.ok) {
      setGone(false);
      setData({ unread: r.data.unread, items: r.data.items });
      setNow(Date.now());
    } else if (r.status === 401 || r.status === 403 || r.status === 404) setGone(true);
    // anything else (offline, a server error): keep what is shown
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0); // not in the effect body itself: the first answer sets state
    const t = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void load();
    const onChanged = () => void load(); // the notifications page marked something read
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
    };
  }, [load]);

  if (gone) return null;
  const unread = data?.unread ?? 0;

  async function markRead(body: { ids: number[] } | { all: true }) {
    setData((d) => (d ? { unread: "all" in body ? 0 : Math.max(0, d.unread - d.items.filter((i) => !i.read && body.ids.includes(i.id)).length), items: d.items.map((i) => ("all" in body || body.ids.includes(i.id) ? { ...i, read: true } : i)) } : d));
    const r = await requestJson("/api/prism/notifications/read", { method: "POST", body, keepalive: true });
    if (!r.ok) void load(); // not saved: show what the server has
  }

  return (
    <div className="relative">
      <button ref={button} type="button" onClick={() => { setOpen((o) => !o); if (!open) void load(); }} aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} aria-expanded={open}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <Bell size={18} aria-hidden="true" />
        {/* a fixed red: dark mode re-points red-600 to a light one, which white text cannot sit on */}
        {unread > 0 && (
          <span aria-hidden="true" className="absolute right-0.5 top-0.5 flex min-w-4 items-center justify-center rounded-full bg-[#dc2626] px-1 text-[0.625rem] font-semibold leading-4 text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      <SidebarPopover open={open} onClose={() => setOpen(false)} trigger={button} label="Notifications" place={(r, win) => placeBelow(r, win, 352, align)} className="flex w-[22rem] flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-2">
          <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
          <button type="button" onClick={() => void markRead({ all: true })} disabled={unread === 0} className="text-xs font-medium text-indigo-700 hover:underline disabled:text-slate-400 disabled:no-underline">
            Mark all as read
          </button>
        </div>
        {!data || data.items.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-slate-500">{data ? "Nothing yet. You are told here when someone mentions you, replies to your comment or needs you on a pull request." : "Loading…"}</p>
        ) : (
          <ul className="max-h-96 min-h-0 divide-y divide-slate-100 overflow-auto">
            {data.items.map((n) => (
              <li key={n.id}>
                <NotificationLink n={n} now={now} onOpen={() => { setOpen(false); if (!n.read) void markRead({ ids: [n.id] }); }} />
              </li>
            ))}
          </ul>
        )}
        <Link href="/prism/notifications" onClick={() => setOpen(false)} className="shrink-0 border-t border-slate-200 px-4 py-2.5 text-center text-sm font-medium text-indigo-700 hover:bg-slate-50 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
          See all notifications
        </Link>
      </SidebarPopover>
    </div>
  );
}
