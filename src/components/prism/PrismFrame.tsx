"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { SidebarResizer } from "./SidebarControls";

/**
 * The frame around every page: the sidebar and the content beside it. The sidebar is a full-height panel that can be dragged wider or narrower and collapsed to an icon rail (SidebarControls). Most pages sit in a padded, centred column. GitHub Docs is a reading
 * workspace with its own file browser and outline, so its content takes the whole remaining width, edge to edge, beside the same sidebar.
 */
export default function PrismFrame({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  const docs = pathname === "/prism/docs" || pathname.startsWith("/prism/docs/");
  // On a small screen the two are stacked: the content row takes the spare height, or a short page would stretch the sidebar's.
  return (
    <div className="sb-grid grid min-h-screen grid-cols-[minmax(0,1fr)] max-lg:grid-rows-[auto_1fr] lg:grid-cols-[var(--sb-eff)_minmax(0,1fr)] lg:transition-[grid-template-columns] lg:duration-200">
      {/* The first Tab stop: lets keyboard users jump past the sidebar (WCAG 2.4.1). Hidden until it has focus. */}
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[#4f46e5] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-2 focus:outline-offset-2 focus:outline-indigo-600">Skip to main content</a>
      <aside className="app-sidebar relative min-w-0 border-b border-slate-200 px-4 py-5 backdrop-blur sb-collapsed:px-3 lg:border-b-0 lg:border-r">{sidebar}<SidebarResizer /></aside>
      {docs ? <main id="main-content" tabIndex={-1} className="min-w-0 outline-none">{children}</main> : <main id="main-content" tabIndex={-1} className="min-w-0 px-4 py-8 outline-none lg:px-10"><div className="mx-auto max-w-[1180px]">{children}</div></main>}
    </div>
  );
}
