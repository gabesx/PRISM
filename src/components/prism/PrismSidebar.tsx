"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BookOpen, GitPullRequest, Eye, User, UserCheck } from "lucide-react";
import { VIEW_PATHS, VIEW_TITLES, viewForFrom } from "@/lib/prism/pulls/http";
import type { ListView } from "@/lib/prism/pulls/list";

// The PRISM sidebar: the four pull request views plus GitHub Docs, nothing else (repository administration stays in Settings). On a pull request page the item it was
// opened from stays highlighted.
const ITEMS: { view: ListView; icon: typeof GitPullRequest }[] = [
  { view: "all", icon: GitPullRequest },
  { view: "authored", icon: User },
  { view: "assigned", icon: UserCheck },
  { view: "review-requests", icon: Eye },
];

export default function PrismSidebar() {
  const pathname = usePathname();
  const from = useSearchParams().get("from");
  const onDocs = pathname === "/prism/docs" || pathname.startsWith("/prism/docs/");
  const active: ListView | null = onDocs ? null : pathname.startsWith("/prism/pull-requests/") ? viewForFrom(from) : (ITEMS.find((i) => VIEW_PATHS[i.view] === pathname)?.view ?? null);
  return (
    <nav aria-label="PRISM" className="min-w-0 lg:sticky lg:top-20 self-start">
      <ul className="flex lg:flex-col gap-1 overflow-x-auto">
        {ITEMS.map(({ view, icon: Icon }) => {
          const on = active === view;
          return (
            <li key={view} className="shrink-0">
              <Link
                href={VIEW_PATHS[view]}
                aria-current={on ? "page" : undefined}
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${on ? "bg-indigo-50 text-indigo-800 font-medium" : "text-slate-700 hover:bg-slate-100"}`}
              >
                <Icon size={16} aria-hidden="true" />
                {VIEW_TITLES[view]}
              </Link>
            </li>
          );
        })}
        <li className="shrink-0">
          <Link
            href="/prism/docs"
            aria-current={onDocs ? "page" : undefined}
            className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${onDocs ? "bg-indigo-50 text-indigo-800 font-medium" : "text-slate-700 hover:bg-slate-100"}`}
          >
            <BookOpen size={16} aria-hidden="true" />
            GitHub Docs
          </Link>
        </li>
      </ul>
    </nav>
  );
}
