"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ACCOUNT_HREF, groupSettingsItems, settingsSectionFor, type NavItem } from "@/lib/nav";

/** Small outline icons keyed by page path. Decorative only (aria-hidden); the label always carries the meaning. */
const ICON_PATHS: Record<string, string> = {
  "/settings": "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  "/settings/branding": "M12 22a10 10 0 1 1 10-10c0 3-2 4-4 4h-2a2 2 0 0 0-1.5 3.3A2 2 0 0 1 12 22ZM7.5 11.5h.01M10.5 7.5h.01M15.5 8.5h.01",
  "/settings/squad": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  "/settings/alerts": "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9ZM13.7 21a2 2 0 0 1-3.4 0",
  "/settings/data-health": "M22 12h-4l-3 9L9 3l-3 9H2",
  "/performance/delivery/sources": "M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3ZM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  "/performance/quality/sources": "M4 3h16a1 1 0 0 1 1 1v6H3V4a1 1 0 0 1 1-1ZM3 14h18v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6ZM7 7h.01M7 17h.01",
  "/settings/auth": "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
  "/settings/users": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM16 11l2 2 4-4",
  "/settings/roles": "M7.5 15.5a4.5 4.5 0 1 1 0-1M12 15l9-9M17 6l2 2M15 8l2 2",
  "/settings/prism": "M12 2 2 7l10 5 10-5-10-5ZM2 17l10 5 10-5M2 12l10 5 10-5",
  "/settings/activity": "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M8 13h8M8 17h8",
  "/settings/workload-analysis": "M2 7h20v14H2zM16 7V3H8v4M2 13h20",
  "/settings/people-groups": "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  "/settings/api-contract": "M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14",
  "/settings/tcms": "M9 3h6v4H9zM5 7h14v14H5zM9 12h6M9 16h4",
  "/settings/account": "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
};

function NavIcon({ href }: { href: string }) {
  const d = ICON_PATHS[href.split("?")[0]] ?? ICON_PATHS["/settings"];
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

/**
 * Settings shell: breadcrumb, a persistent grouped sidebar on large screens (a disclosure menu on small ones) and the
 * page content beside it. The items come from buildNav, so roles and hidden features apply exactly as they do to the
 * header. The sidebar is plain links in plain lists: operable by keyboard and screen reader, with the current page
 * marked aria-current.
 */
export default function SettingsNav({ items, children }: { items: NavItem[]; children?: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const activeHref = items
    .map((it) => it.href.split("?")[0])
    .filter((h) => (h === "/settings" ? pathname === h : pathname === h || pathname.startsWith(`${h}/`)))
    .sort((a, b) => b.length - a.length)[0];
  const active = items.find((it) => it.href.split("?")[0] === activeHref);
  const groups = groupSettingsItems(items);
  const isAccount = pathname === ACCOUNT_HREF;

  const breadcrumb = (
    <nav aria-label="Breadcrumb" className="mb-3 text-sm text-slate-500">
      <ol className="flex flex-wrap items-center gap-1.5">
        {isAccount ? (
          // My account is reached from the profile menu, not from Settings, so it has its own trail.
          <>
            <li>Profile</li>
            <li aria-hidden="true" className="text-slate-300">/</li>
            <li aria-current="page" className="font-semibold text-slate-900">My account</li>
          </>
        ) : (
          <>
            <li>
              <Link href={items[0]?.href ?? ACCOUNT_HREF} className="rounded hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600">
                Settings
              </Link>
            </li>
            {active && (
              <>
                <li aria-hidden="true" className="text-slate-300">/</li>
                <li>{settingsSectionFor(active.href).toUpperCase()}</li>
                <li aria-hidden="true" className="text-slate-300">/</li>
                <li aria-current="page" className="font-semibold text-slate-900">{active.label}</li>
              </>
            )}
          </>
        )}
      </ol>
    </nav>
  );

  const sidebar = (
    <nav aria-label="Settings" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:sticky lg:top-4">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="settings-nav-groups"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between rounded-lg text-left text-xs font-bold uppercase tracking-wider text-slate-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 lg:pointer-events-none lg:cursor-default"
      >
        <span>
          <span className="lg:hidden">{active?.label ?? "Settings"} · </span>Settings navigation
        </span>
        <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-4 w-4 transition-transform lg:hidden ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div id="settings-nav-groups" className={`${open ? "block" : "hidden"} lg:block`}>
        <ul className="mt-3 space-y-5 border-t border-slate-100 pt-4">
          {groups.map((group) => {
            const headingId = `settings-section-${group.section.toLowerCase().replace(/[^a-z]+/g, "-")}`;
            return (
              <li key={group.section}>
                <p id={headingId} className="mb-2 px-2 text-[11px] font-bold uppercase tracking-widest text-indigo-700">
                  {group.section}
                </p>
                <ul aria-labelledby={headingId} className="space-y-1">
                  {group.items.map((it) => {
                    const isActive = it.href === active?.href;
                    return (
                      <li key={it.href}>
                        <Link
                          href={it.href}
                          title={it.hint}
                          aria-current={isActive ? "page" : undefined}
                          onClick={() => setOpen(false)}
                          className={`flex items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                            isActive
                              ? "border-indigo-200 bg-indigo-50 font-semibold text-indigo-700"
                              : "border-transparent font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                          }`}
                        >
                          <NavIcon href={it.href} />
                          <span className="min-w-0 flex-1 truncate">{it.label}</span>
                          {isActive && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-600" />}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );

  if (isAccount) {
    return (
      <div className="mx-auto max-w-3xl">
        {breadcrumb}
        {children}
      </div>
    );
  }
  return (
    <div className="grid gap-5 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-6">
      <aside className="lg:self-start">{sidebar}</aside>
      <div className="min-w-0">
        {breadcrumb}
        {children}
      </div>
    </div>
  );
}
