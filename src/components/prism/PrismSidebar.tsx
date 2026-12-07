"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BookOpen, GitPullRequest, Eye, User, UserCheck } from "lucide-react";
import { VIEW_PATHS, VIEW_TITLES, viewForFrom } from "@/lib/prism/pulls/http";
import type { ListView } from "@/lib/prism/pulls/list";
import NotificationBell from "./NotificationBell";
import ThemeToggle from "./ThemeToggle";
import { useSecretClicks } from "./useSecretClicks";

// The one sidebar of the application: the four pull request views and GitHub Docs, then Settings. On a pull request page the item it was opened from
// stays highlighted. The application has no header of its own (the catalogue provides the chrome), so the person and the notification bell live here too.
const ITEMS: { view: ListView; icon: typeof GitPullRequest }[] = [
  { view: "all", icon: GitPullRequest },
  { view: "authored", icon: User },
  { view: "assigned", icon: UserCheck },
  { view: "review-requests", icon: Eye },
];
const item = (on: boolean) =>
  `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[15px] whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "bg-gradient-to-r from-indigo-600 to-violet-600 font-medium text-white shadow-lg shadow-indigo-600/30" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`;

export default function PrismSidebar({ userName }: { userName?: string }) {
  const pathname = usePathname();
  const openSettings = useSecretClicks("/settings"); // Settings has no menu entry: seven quick clicks on "PRISM" open it
  const from = useSearchParams().get("from");
  const onDocs = pathname === "/prism/docs" || pathname.startsWith("/prism/docs/");
  const onSettings = pathname === "/settings" || pathname.startsWith("/settings/");
  const active: ListView | null = onDocs || onSettings ? null : pathname.startsWith("/prism/pull-requests/") ? viewForFrom(from) : (ITEMS.find((i) => VIEW_PATHS[i.view] === pathname)?.view ?? null);
  return (
    <nav aria-label="PRISM" className="min-w-0 lg:sticky lg:top-4 self-start">
      <div className="mb-4 flex items-center justify-between gap-2 px-1">
        <span className="truncate text-base text-slate-500" onClick={openSettings}><span className="bg-gradient-to-r from-indigo-500 to-fuchsia-500 bg-clip-text text-xl font-extrabold tracking-tight text-transparent">PRISM</span>{userName ? <span className="ml-2.5 font-normal">{userName}</span> : null}</span>
        <div className="flex shrink-0 items-center">
          <ThemeToggle />
          <NotificationBell align="left" />
        </div>
      </div>
      <ul className="flex lg:flex-col gap-1.5 overflow-x-auto">
        {ITEMS.map(({ view, icon: Icon }) => (
          <li key={view} className="shrink-0">
            <Link href={VIEW_PATHS[view]} aria-current={active === view ? "page" : undefined} className={item(active === view)}>
              <Icon size={16} aria-hidden="true" />
              {VIEW_TITLES[view]}
            </Link>
          </li>
        ))}
        <li className="shrink-0">
          <Link href="/prism/docs" aria-current={onDocs ? "page" : undefined} className={item(onDocs)}>
            <BookOpen size={16} aria-hidden="true" />
            GitHub Docs
          </Link>
        </li>
      </ul>
    </nav>
  );
}
