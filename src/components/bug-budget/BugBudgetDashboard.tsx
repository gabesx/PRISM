"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { applyStatCardPatch, MESSAGES, type DashboardQueryState, type StatCardId } from "@/lib/performance/bugBudgetDomain";
import { apiJson, countActiveFilters, defaultVisibleColumns, loadVisibleColumns, parseDashboardQuery, toQueryString, type BugBudgetListResponse, type ColumnId, type NavOptions } from "./bugBudgetUi";
import { ColumnVisibilityModal, DashboardHeader, ScopeBanner, SeverityPanel, StatCards } from "./DashboardParts";
import { FilterPanel } from "./FilterPanel";
import { IssuesTable } from "./IssuesTable";
import { SummaryModal } from "./SummaryModal";

/** Keep only paging/sorting keys: what "reset filters" preserves. */
function tableStateKeys(state: DashboardQueryState): DashboardQueryState {
  const next: DashboardQueryState = {};
  if (state.per_page) next.per_page = state.per_page;
  if (state.sort) next.sort = state.sort;
  if (state.direction) next.direction = state.direction;
  return next;
}

type Settled = { key: string; data: BugBudgetListResponse | null; error: string | null };

/**
 * The Bug Budget dashboard (ported from Momus): stat cards, severity panel, filters, issues table, Open Bug / Defect summaries, column choice,
 * CSV export. The filter state IS the URL (shareable, survives reload, Back/Forward work); every change pushes a new URL and the data follows it.
 */
export default function BugBudgetDashboard({ canManageSettings = false }: { canManageSettings?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const state = parseDashboardQuery(new URLSearchParams(searchParams.toString()));
  const qs = toQueryString(state);

  const [settled, setSettled] = useState<Settled | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visible, setVisible] = useState<Record<ColumnId, boolean>>(() => (typeof window === "undefined" ? defaultVisibleColumns() : loadVisibleColumns()));
  const [toast, setToast] = useState<string | null>(null);
  const [bugSummaryOpen, setBugSummaryOpen] = useState(false);
  const [defectSummaryOpen, setDefectSummaryOpen] = useState(false);

  const requestKey = `${qs}#${retryTick}`;
  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    void apiJson<BugBudgetListResponse>(`/api/bug-budget${qs}`, { signal: abort.signal }).then((res) => {
      if (cancelled) return; // a newer request superseded this one
      setSettled((prev) => ({ key: requestKey, data: res.success ? res : prev?.data ?? null, error: res.success ? null : res.message ?? "Failed to load bug budget data" }));
    });
    return () => {
      cancelled = true; // a newer request supersedes this one: ignore its answer and stop waiting for it
      abort.abort();
    };
  }, [qs, requestKey]);

  const loading = settled?.key !== requestKey;
  const data = settled?.data ?? null;
  const error = !loading && settled?.error && dismissed !== requestKey ? settled.error : null;

  // A change the user would want to step back over (a select, a date, a page) pushes a history entry; text still being typed replaces the current one.
  const go = (next: DashboardQueryState, opts?: NavOptions) => {
    const href = `${pathname}${toQueryString(next)}`;
    if (opts?.replace) router.replace(href, { scroll: false });
    else router.push(href, { scroll: false });
  };
  const resetFilters = () => go(tableStateKeys(state));
  const onStat = (id: StatCardId) => go(applyStatCardPatch(state, id, new Date().toISOString()));

  const exportHref = `/api/bug-budget/export/csv${qs}`;
  const activeCount = data?.active_filter_count ?? countActiveFilters(state);

  return (
    <main className="mx-auto w-full max-w-[1800px] space-y-4 px-6 pb-10 pt-5">
      <DashboardHeader onOpenBug={() => setBugSummaryOpen(true)} onOpenDefect={() => setDefectSummaryOpen(true)} onColumns={() => setColumnsOpen(true)} exportHref={exportHref} canManageSettings={canManageSettings} />

      {error && (
        <div role="alert" className="flex items-center justify-between rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <span>{error}</span>
          <div className="flex gap-2">
            <button type="button" className="underline" onClick={() => setRetryTick((t) => t + 1)}>Retry</button>
            <button type="button" aria-label="Dismiss" onClick={() => setDismissed(requestKey)} className="text-lg leading-none">×</button>
          </div>
        </div>
      )}

      <ScopeBanner activeFilterCount={activeCount} filteredTotal={data?.pagination.total ?? 0} databaseTotal={data?.database_total ?? 0} excludedDeleted={data?.excluded_deleted ?? 0} onViewAll={resetFilters} />
      <StatCards stats={data?.stats ?? null} loading={loading} onSelect={onStat} />
      <SeverityPanel breakdown={data?.stats.severity_breakdown} loading={loading} />
      <FilterPanel state={state} options={data?.filter_options ?? null} activeCount={activeCount} open={filtersOpen} onToggle={() => setFiltersOpen((v) => !v)} onChange={go} onReset={resetFilters} />
      <IssuesTable issues={data?.issues ?? []} pagination={data?.pagination ?? null} jiraBrowseBase={data?.jira_browse_base ?? ""} visible={visible} state={state} loading={loading} notice={data?.notice} onChange={go} onClearFilters={resetFilters} />

      <ColumnVisibilityModal
        open={columnsOpen}
        initial={visible}
        onClose={() => setColumnsOpen(false)}
        onApplied={(vis) => {
          setVisible(vis);
          setToast(MESSAGES.M04);
          window.setTimeout(() => setToast(null), 4000);
        }}
      />
      <SummaryModal kind="bug" open={bugSummaryOpen} onClose={() => setBugSummaryOpen(false)} initialYear={state.year ?? String(new Date().getFullYear())} jiraBrowseBase={data?.jira_browse_base ?? ""} statusOptions={data?.filter_options?.statuses ?? []} />
      <SummaryModal kind="defect" open={defectSummaryOpen} onClose={() => setDefectSummaryOpen(false)} initialYear={state.year ?? String(new Date().getFullYear())} jiraBrowseBase={data?.jira_browse_base ?? ""} statusOptions={data?.filter_options?.statuses ?? []} />

      {toast && <div role="status" className="fixed bottom-4 right-4 rounded-md bg-slate-900 px-4 py-2 text-sm text-white shadow-lg">{toast}</div>}
    </main>
  );
}
