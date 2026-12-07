"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The frame around every PRISM page. Pull request pages keep the sidebar and the padded column. GitHub Docs is a reading workspace with its own
 * file browser and outline, so it gets the whole width below the header: no sidebar, no gutter (the PRISM menu in the header still reaches every view).
 */
export default function PrismFrame({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/prism/docs" || pathname.startsWith("/prism/docs/")) return <main className="min-w-0">{children}</main>;
  return (
    <div className="mx-auto grid max-w-[1280px] grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 lg:grid-cols-[210px_minmax(0,1fr)]">
      {sidebar}
      <main className="min-w-0">{children}</main>
    </div>
  );
}
