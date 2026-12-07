"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  parseTrackerParams,
  trackerParamsToQuery,
  type TrackerParams,
  type TrackerSortColumn,
  type TrackerTab,
} from "@/lib/performance/qaTracker";
import QaTrackerTable, { type TrackerTableRow } from "./QaTrackerTable";
import {
  TrackerActiveChips,
  TrackerFieldSettingsModal,
  TrackerFilters,
  TrackerProjectNav,
  TrackerTabs,
  type ChipKey,
  type TrackerFilterOptions,
} from "./QaTrackerFilters";

type TrackerResponse = {
  success: boolean;
  message?: string;
  rows: TrackerTableRow[];
  total: number;
  tab_counts: Record<TrackerTab, number>;
  project_counts: { project: string; count: number }[];
  filter_options: TrackerFilterOptions;
  excluded_fields: string[];
  can_edit_field_settings: boolean;
  can_manage_deletions: boolean;
  can_edit_rows: boolean;
  description_synced: boolean;
  jira_browse_base: string;
  meta: { last_updated_label: string };
};

/** Rejects a response (or retained HMR state) that predates the current shape, instead of crashing mid-render. */
function isTrackerResponse(res: Partial<TrackerResponse>): res is TrackerResponse {
  return (
    Array.isArray(res.rows) &&
    typeof res.total === "number" &&
    res.tab_counts != null &&
    Array.isArray(res.project_counts) &&
    res.filter_options != null &&
    Array.isArray(res.filter_options.reporters) &&
    Array.isArray(res.filter_options.missing_fields)
  );
}

const BTN = "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50";

export default function QaTrackerView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentYear = new Date().getFullYear();
  const params = parseTrackerParams(new URLSearchParams(searchParams.toString()), currentYear);
  const qs = trackerParamsToQuery(params);

  const [refreshTick, setRefreshTick] = useState(0);
  const [data, setData] = useState<TrackerResponse | null>(null);
  const [result, setResult] = useState<{ key: string; error: string | null } | null>(null);
  const requestKey = `${qs}#${refreshTick}`;
  const loading = result?.key !== requestKey;
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const error = loading || result.error === dismissedError ? null : result.error;

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fieldSettingsOpen, setFieldSettingsOpen] = useState(false);
  // The draft belongs to one URL state; navigating (tabs, back/forward) discards it.
  const [draftState, setDraftState] = useState<{ qs: string; draft: TrackerParams } | null>(null);
  const draft = draftState?.qs === qs ? draftState.draft : params;

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/qa/tracker${qs}`, { signal: ctrl.signal })
      .then((r) => r.json() as Promise<TrackerResponse>)
      .then((res) => {
        const ok = res.success && isTrackerResponse(res);
        if (ok) setData(res);
        setResult({
          key: requestKey,
          error: ok ? null : (res.message ?? "Unexpected tracker response — reload the page."),
        });
      })
      .catch((e) => {
        if (e.name !== "AbortError") setResult({ key: requestKey, error: "Failed to load tracker data." });
      });
    return () => ctrl.abort();
  }, [qs, requestKey]);

  const push = useCallback(
    (next: TrackerParams) => router.replace(`${pathname}${trackerParamsToQuery(next)}`, { scroll: false }),
    [pathname, router]
  );
  const update = (patch: Partial<TrackerParams>) => push({ ...params, ...patch });

  const removeChip = (key: ChipKey) => {
    switch (key) {
      case "year":
        return update({ year: "all", page: 1 });
      case "issue_type":
        return update({ issueType: null, page: 1 });
      case "missing_field":
        return update({ missingField: null, page: 1 });
      case "exclude_projects":
        return update({ excludeProjects: [], page: 1 });
      default:
        return update({ [key]: null, page: 1 } as Partial<TrackerParams>);
    }
  };

  const onSortChange = (column: TrackerSortColumn) =>
    update({
      sort: column,
      direction: params.sort === column && params.direction === "asc" ? "desc" : "asc",
      page: 1,
    });

  const resetFilters = () => {
    const next: TrackerParams = {
      ...params,
      year: currentYear,
      project: null,
      excludeProjects: [],
      issueType: null,
      q: null,
      missingField: null,
      reporter: null,
      creator: null,
      owner: null,
      sort: null,
      direction: null,
      page: 1,
    };
    setDraftState({ qs, draft: next });
    push(next);
  };

  const hasActiveFilters = Boolean(
    params.year !== currentYear ||
      params.issueType ||
      params.missingField ||
      params.q ||
      params.project ||
      params.reporter ||
      params.creator ||
      params.owner ||
      params.excludeProjects.length
  );

  const projectNavTotal = data?.project_counts.reduce((sum, p) => sum + p.count, 0) ?? 0;
  const emptyOptions: TrackerFilterOptions = {
    projects: [],
    years: [],
    missing_fields: [],
    reporters: [],
    creators: [],
    owners: [],
  };

  return (
    <main className="mx-auto w-full max-w-[1800px] space-y-4 px-6 pb-10 pt-5">
      <header className="flex flex-wrap items-start justify-between gap-5">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight text-slate-900">Bug Defect Tracker</h1>
          <p className="text-sm text-slate-500">Incomplete fields, descriptions, and test execution links</p>
        </div>
        <div className="flex flex-wrap items-center gap-3.5">
          <div className="flex min-w-[7.5rem] flex-col rounded-[10px] border border-orange-300 bg-orange-50 px-3.5 py-2">
            <span className="text-2xl font-bold leading-tight tabular-nums text-orange-700">{data?.tab_counts.missing_fields ?? 0}</span>
            <span className="text-xs text-slate-500">Incomplete Issues</span>
          </div>
          {data?.meta?.last_updated_label && (
            <div className="text-sm">
              <span className="text-slate-500">Last Updated:</span> {data.meta?.last_updated_label}
            </div>
          )}
          <button type="button" className={BTN} onClick={() => setRefreshTick((t) => t + 1)} disabled={loading}>
            Refresh
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="flex items-center justify-between rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <span>{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setDismissedError(error)} className="text-lg leading-none">
            ×
          </button>
        </div>
      )}

      <section className="rounded-[10px] border border-slate-200 bg-white px-4 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <TrackerTabs
              active={params.tab}
              counts={data?.tab_counts ?? { missing_fields: 0, all: 0, potentially_deleted: 0, no_linked_test: 0, deleted: 0 }}
              onChange={(tab) => update({ tab, page: 1 })}
              canManageDeletions={data?.can_manage_deletions ?? false}
            />
            <TrackerActiveChips state={params} onRemove={removeChip} />
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className={BTN} onClick={() => setFieldSettingsOpen(true)}>
              Field Settings
            </button>
            <button
              type="button"
              className={`${BTN} ${hasActiveFilters ? "border-blue-700 text-blue-700" : ""}`}
              onClick={() => setFiltersOpen((v) => !v)}
            >
              Filters
            </button>
          </div>
        </div>

        <TrackerFilters
          draft={draft}
          options={data?.filter_options ?? emptyOptions}
          open={filtersOpen}
          onDraftChange={(patch) => setDraftState({ qs, draft: { ...draft, ...patch } })}
          onApply={() => push({ ...params, ...draft, tab: params.tab, page: 1, pageSize: params.pageSize })}
          onReset={resetFilters}
        />
      </section>

      <TrackerProjectNav
        projects={data?.project_counts ?? []}
        active={params.project}
        total={projectNavTotal || data?.total || 0}
        onSelect={(project) => update({ project, page: 1 })}
      />

      <QaTrackerTable
        rows={data?.rows ?? []}
        total={data?.total ?? 0}
        page={params.page}
        pageSize={params.pageSize}
        loading={loading}
        jiraBrowseBase={data?.jira_browse_base ?? ""}
        view={params.tab}
        descriptionSynced={data?.description_synced ?? false}
        canManageDeletions={data?.can_manage_deletions ?? false}
        canEditRows={data?.can_edit_rows ?? false}
        onDeletionChanged={() => setRefreshTick((t) => t + 1)}
        sort={params.sort}
        direction={params.direction}
        onSortChange={onSortChange}
        onPageChange={(page) => update({ page })}
        onPageSizeChange={(pageSize) => update({ pageSize, page: 1 })}
      />

      <TrackerFieldSettingsModal
        open={fieldSettingsOpen}
        excludedFields={data?.excluded_fields ?? []}
        canEdit={data?.can_edit_field_settings ?? false}
        onClose={() => setFieldSettingsOpen(false)}
        onSaved={(excluded) => {
          if (params.missingField && excluded.includes(params.missingField)) update({ missingField: null, page: 1 });
          else setRefreshTick((t) => t + 1);
        }}
      />
    </main>
  );
}
