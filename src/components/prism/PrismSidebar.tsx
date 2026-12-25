"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BookOpen, Bookmark, ChartColumn, GitPullRequest, Eye, User, UserCheck } from "lucide-react";
import { viewForFrom } from "@/lib/prism/pulls/http";
import type { SavedViewLink } from "@/lib/prism/pulls/savedViews";
import { SIDEBAR_ENTRIES, type SidebarEntryId } from "@/lib/prism/sidebar";
import NotificationBell from "./NotificationBell";
import QuickSwitcher from "./QuickSwitcher";
import ThemeToggle from "./ThemeToggle";
import { SidebarToggle } from "./SidebarControls";
import GithubProfileMenu from "./GithubProfileMenu";
import { useOpenCounts } from "./useOpenCounts";
import { useSecretClicks } from "./useSecretClicks";

// The one sidebar of the application: the quick switcher, the pull request views, Insights and GitHub Docs, then the views this person pinned. On a pull request page the item it was opened from
// stays highlighted. The application has no header of its own (the catalogue provides the chrome), so the person and the notification bell live here too.
const ICONS: Record<SidebarEntryId, typeof GitPullRequest> = { all: GitPullRequest, authored: User, assigned: UserCheck, "review-requests": Eye, insights: ChartColumn, docs: BookOpen };

/** Which entry the page belongs to, or null (Settings, or a page that has none). A pull request belongs to the list it was opened from. */
export function activeEntry(pathname: string, from: string | null): SidebarEntryId | null {
  const under = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  if (under("/prism/pull-requests")) return viewForFrom(from);
  if (under("/prism/docs")) return "docs";
  return SIDEBAR_ENTRIES.find((e) => e.href === pathname)?.id ?? null;
}

/** Is the page this saved view, whatever page of its results is open? */
export function isViewOpen(href: string, pathname: string, params: { get(name: string): string | null }): boolean {
  const [path, search = ""] = href.split("?");
  const wanted = new URLSearchParams(search);
  return path === pathname && ["q", "tab"].every((k) => (wanted.get(k) ?? "") === (params.get(k) ?? ""));
}

const item = (on: boolean) =>
  `flex items-center gap-3 rounded-xl px-3.5 py-2.5 sb-collapsed:justify-center sb-collapsed:px-0 text-[0.9375rem] whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "bg-gradient-to-r from-indigo-600 to-[#7f22fe] font-medium text-white shadow-lg shadow-indigo-600/30" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`;

/** `pinned`: this person's own pinned saved views. `hidden`: entries an administrator turned off in Settings > Sidebar. The Pull Request List is always shown. */
export default function PrismSidebar({ userName, hidden = [], pinned = [] }: { userName?: string; hidden?: string[]; pinned?: SavedViewLink[] }) {
  const pathname = usePathname();
  const openSettings = useSecretClicks("/settings"); // Settings has no menu entry: seven quick clicks on "PRISM" open it
  const params = useSearchParams();
  const openView = pinned.find((v) => isViewOpen(v.href, pathname, params))?.id ?? null;
  const active = openView === null ? activeEntry(pathname, params.get("from")) : null; // one current page: the saved view, not also the list it is made of
  const counts = useOpenCounts(pathname, !hidden.includes("assigned") || !hidden.includes("review-requests"));
  return (
    <nav aria-label="PRISM" className="flex min-w-0 flex-col self-start lg:sticky lg:top-5 lg:h-[calc(100vh-2.5rem)]">
      <div className="mb-4 flex items-center justify-between gap-2 px-1 sb-collapsed:flex-col sb-collapsed:px-0">
        <span className="truncate text-base text-slate-500" onClick={openSettings}><span className="bg-gradient-to-r from-indigo-500 to-fuchsia-500 bg-clip-text text-2xl font-extrabold tracking-tight text-transparent">P<span className="sb-collapsed:hidden">R<span className="relative inline-block">I<span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rotate-180 text-[5px] font-bold leading-none tracking-tighter text-white [writing-mode:vertical-rl]">gabesx</span></span>SM</span></span></span>
        <div className="flex shrink-0 items-center sb-collapsed:flex-col">
          <SidebarToggle />
          <ThemeToggle />
          <NotificationBell align="left" />
        </div>
      </div>
      <QuickSwitcher />
      <ul className="relative flex lg:flex-col gap-1.5 overflow-x-auto">{/* relative: the hidden words inside must scroll with it, not widen the page */}
        {SIDEBAR_ENTRIES.filter((e) => e.locked || !hidden.includes(e.id)).map(({ id, href, label }) => {
          const Icon = ICONS[id];
          const count = counts[id];
          return (
            <li key={id} className="shrink-0">
              <Link href={href} aria-current={active === id ? "page" : undefined} className={item(active === id)}>
                <Icon size={16} aria-hidden="true" />
                <span className="sb-collapsed:sr-only">{label}</span>
                {count ? <span className={`ml-auto rounded-full px-2 py-0.5 text-xs sb-collapsed:sr-only ${active === id ? "bg-white/20" : "bg-slate-100 text-slate-700"}`}>{count > 99 ? "99+" : count}<span className="sr-only"> open</span></span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
      {pinned.length > 0 && (
        <section aria-labelledby="pinned-views" className="mt-5 min-w-0 sb-collapsed:hidden">
          <h2 id="pinned-views" className="px-3.5 pb-1 text-xs font-semibold text-slate-500">Saved views</h2>
          <ul className="flex gap-1 overflow-x-auto lg:flex-col">
            {pinned.map((v) => (
              <li key={v.id} className="min-w-0 max-lg:max-w-60 max-lg:shrink-0">
                <Link href={v.href} title={v.name} aria-current={openView === v.id ? "page" : undefined} className={item(openView === v.id)}>
                  <Bookmark size={16} aria-hidden="true" className="shrink-0" />
                  <span className="truncate">{v.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {userName ? <GithubProfileMenu userName={userName} /> : null}
    </nav>
  );
}
