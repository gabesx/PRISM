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
  return (
    <div className="sb-grid grid min-h-screen grid-cols-[minmax(0,1fr)] lg:grid-cols-[var(--sb-eff)_minmax(0,1fr)] lg:transition-[grid-template-columns] lg:duration-200">
      <aside className="app-sidebar relative min-w-0 border-b border-slate-200 px-4 py-5 backdrop-blur sb-collapsed:px-3 lg:border-b-0 lg:border-r">{sidebar}<SidebarResizer /></aside>
      {docs ? <main className="min-w-0">{children}</main> : <main className="min-w-0 px-4 py-8 lg:px-10"><div className="mx-auto max-w-[1180px]">{children}</div></main>}
    </div>
  );
}
