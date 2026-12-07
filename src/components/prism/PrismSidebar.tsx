"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BookOpen, GitPullRequest, Eye, Plug, User, UserCheck, UserCog } from "lucide-react";
import { ACCOUNT_HREF } from "@/lib/nav";
import { VIEW_PATHS, VIEW_TITLES, viewForFrom } from "@/lib/prism/pulls/http";
import type { ListView } from "@/lib/prism/pulls/list";
import NotificationBell from "./NotificationBell";

// The one sidebar of the application: the four pull request views and GitHub Docs, then Settings. On a pull request page the item it was opened from
// stays highlighted. The application has no header of its own (the catalogue provides the chrome), so the person and the notification bell live here too.
const ITEMS: { view: ListView; icon: typeof GitPullRequest }[] = [
  { view: "all", icon: GitPullRequest },
  { view: "authored", icon: User },
  { view: "assigned", icon: UserCheck },
  { view: "review-requests", icon: Eye },
];
const SETTINGS: { href: string; label: string; icon: typeof Plug }[] = [
  { href: "/settings/prism", label: "PRISM Integration", icon: Plug },
  { href: ACCOUNT_HREF, label: "My GitHub account", icon: UserCog },
];

const item = (on: boolean) =>
  `flex items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "bg-indigo-50 text-indigo-800 font-medium" : "text-slate-700 hover:bg-slate-100"}`;
const heading = "hidden lg:block px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-slate-400";

export default function PrismSidebar({ userName }: { userName?: string }) {
  const pathname = usePathname();
  const from = useSearchParams().get("from");
  const onDocs = pathname === "/prism/docs" || pathname.startsWith("/prism/docs/");
  const onSettings = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const active: ListView | null = onDocs || pathname.startsWith("/settings") ? null : pathname.startsWith("/prism/pull-requests/") ? viewForFrom(from) : (ITEMS.find((i) => VIEW_PATHS[i.view] === pathname)?.view ?? null);
  return (
    <nav aria-label="PRISM" className="min-w-0 lg:sticky lg:top-4 self-start">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <span className="truncate text-sm font-semibold text-slate-900">PRISM{userName ? <span className="ml-2 font-normal text-slate-500">{userName}</span> : null}</span>
        <NotificationBell align="left" />
      </div>
      <ul className="flex lg:flex-col gap-1 overflow-x-auto">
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
        <li aria-hidden="true" className={heading}>Settings</li>
        {SETTINGS.map(({ href, label, icon: Icon }) => (
          <li key={href} className="shrink-0">
            <Link href={href} aria-current={onSettings(href) ? "page" : undefined} className={item(onSettings(href))}>
              <Icon size={16} aria-hidden="true" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
