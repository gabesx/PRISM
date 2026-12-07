"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The frame around every page: the sidebar and the content beside it. Most pages sit in a padded, centred column. GitHub Docs is a reading
 * workspace with its own file browser and outline, so its content takes the whole remaining width, edge to edge, beside the same sidebar.
 */
export default function PrismFrame({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/prism/docs" || pathname.startsWith("/prism/docs/")) {
    return (
      <div className="grid min-h-screen grid-cols-[minmax(0,1fr)] lg:grid-cols-[210px_minmax(0,1fr)]">
        <div className="px-4 py-4 lg:pr-0">{sidebar}</div>
        <main className="min-w-0">{children}</main>
      </div>
    );
  }
  return (
    <div className="mx-auto grid max-w-[1280px] grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 lg:grid-cols-[210px_minmax(0,1fr)]">
      {sidebar}
      <main className="min-w-0">{children}</main>
    </div>
  );
}
