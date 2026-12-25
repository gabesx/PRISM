import { useEffect, useState } from "react";
import type { SidebarEntryId } from "@/lib/prism/sidebar";
import { requestJson } from "./api";

type Counts = Partial<Record<SidebarEntryId, number>>;

/** The open counts beside the sidebar's personal entries. Asked for after the page is there, again on every page change and when the tab comes back, and not at all while neither entry is shown. */
export function useOpenCounts(pathname: string, wanted: boolean): Counts {
  const [counts, setCounts] = useState<Counts>({});
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const load = () =>
      void requestJson<{ assigned: number; reviewRequests: number | null }>("/api/prism/me/counts").then((r) => {
        if (live && r.ok) setCounts({ assigned: r.data.assigned, "review-requests": r.data.reviewRequests ?? undefined });
      });
    const onVisible = () => document.visibilityState === "visible" && load();
    load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname, wanted]);
  return counts;
}
