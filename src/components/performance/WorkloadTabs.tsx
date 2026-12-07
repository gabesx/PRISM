"use client";

import type { ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import WorkloadDistributionView from "@/components/performance/WorkloadDistributionView";

const TABS = [{ id: "overview", label: "Overview" }, { id: "distribution", label: "Distribution" }] as const;

/** Two-tab strip above the existing Workload view; the active tab lives in `?tab=`. Overview is the untouched WorkloadView passed as children. */
export default function WorkloadTabs({ children, jiraBaseUrl }: { children: ReactNode; jiraBaseUrl: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const active = params.get("tab") === "distribution" ? "distribution" : "overview";

  const select = (id: string) => {
    // Each tab keeps its own query: leaving Distribution drops its filters so they cannot leak into the Overview.
    router.replace(id === "distribution" ? `${pathname}?tab=distribution` : pathname, { scroll: false });
  };

  return (
    <div>
      <div role="tablist" aria-label="Workload sections" className="mx-auto flex max-w-[1600px] gap-1 border-b border-slate-200 px-4 pt-3">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`workload-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={active === t.id}
            aria-controls={`workload-panel-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => select(t.id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                select(t.id === "overview" ? "distribution" : "overview");
                document.getElementById(`workload-tab-${t.id === "overview" ? "distribution" : "overview"}`)?.focus();
              }
            }}
            className={`-mb-px rounded-t-lg border-b-2 px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${active === t.id ? "border-slate-800 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {active === "overview" ? (
        <div role="tabpanel" id="workload-panel-overview" aria-labelledby="workload-tab-overview">{children}</div>
      ) : (
        <div role="tabpanel" id="workload-panel-distribution" aria-labelledby="workload-tab-distribution" className="mx-auto max-w-[1600px] p-4">
          <WorkloadDistributionView jiraBaseUrl={jiraBaseUrl} />
        </div>
      )}
    </div>
  );
}
