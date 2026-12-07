# Merge Events into Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fold the `/performance/events` per-person GitHub activity table (and its per-MR drill-down modal) into `/performance/dashboard` as a new "People activity" section, then delete the standalone Events page and redirect its URL to Dashboard.

**Architecture:** `EventsView.tsx` is a monolithic client component that owns its own date-filter UI, fetches `/api/performance/events`, and renders a sortable people table plus a row-click drill-down modal. `GithubDashboardView.tsx` already owns a richer set of filters (division pills, person dropdown, date preset + custom range) and a stack of `<section>`s. Rather than duplicate filter UI, extract the table + modal out of `EventsView.tsx` into a new `PeopleActivityPanel.tsx` dashboard subcomponent that takes `start`/`end`/`division`/`personId` as props from `GithubDashboardView`, fetches the **unchanged** `/api/performance/events` route itself (a separate network call from the main dashboard payload — this mirrors how Events and Dashboard already run parallel, un-deduped SCM reads today), and narrows the results to the selected division/person **client-side** (each row already carries `division` and `userId`). Mount it as a new section between "Work summary" and "Analytics". Finally, turn `/performance/events`'s page into a `redirect()` to `/performance/dashboard`, delete the now-unused `EventsView.tsx`, and drop the separate "Events" nav entry.

**Tech Stack:** Next.js App Router (custom fork — see `AGENTS.md`; check `node_modules/next/dist/docs/` before touching routing conventions), TypeScript, Prisma, Vitest (`node` environment, `src/**/*.test.ts` only — no component-test harness exists, so UI changes are verified manually via the dev server, not with unit tests).

**Spec:** This plan's spec is the merge decision itself, recorded here: fold Events' people-activity table + drill-down modal into Dashboard's existing section stack as a new "People activity" section (not a tabs-based combination — Dashboard has no tab UI anywhere and the prior People→Workload merge set the precedent of folding, not tabbing). `/api/performance/events` (the route and `src/lib/performance/events.ts`) is reused byte-for-byte by the new panel — no request/response shape changes, so unlike the People→Workload precedent this merge needs **no cache-key version bump**. Then redirect `/performance/events` (307) to `/performance/dashboard` and remove the separate nav entry. `/performance/people/[id]` (linked from the drill-down modal's "full profile →") is unaffected and stays exactly where it is.

## Global Constraints

- Only the standalone `/performance/events` page (`src/app/(authenticated)/performance/events/page.tsx`) and its client component (`src/components/performance/EventsView.tsx`) are removed. `/api/performance/events/route.ts` and `src/lib/performance/events.ts` (`buildEventsSummary`, `buildUserDetail`) are untouched and keep their existing test coverage (`src/app/api/performance/events/route.test.ts`, `src/lib/performance/events.test.ts`) unmodified.
- Because the API response shape is unchanged, its `cached()` logical key (`performance:scm_events:{start}:{end}` in `src/app/api/performance/events/route.ts:71`) does **not** need a version bump — a running deploy reading a pre-merge cache entry gets the exact same shape the new panel expects.
- The new panel filters by `division`/`personId` **client-side** against rows the API already returned — it must not add `division`/`person_id` query params to `/api/performance/events` (that route doesn't accept them; the dashboard route's division/person scoping is a separate, unrelated implementation in `src/lib/performance/scmDashboardQuery.ts`). Every row in `EventsPerson` (`src/lib/performance/events.ts:39-54`) already carries `division: string | null` and `userId: number | null`, which is sufficient to filter locally.
- §2.4 visibility scoping is unaffected — it happens entirely inside the untouched `/api/performance/events` route (`scmScopeFor`/`authorInScope`), so the panel only ever receives rows the signed-in actor may see, regardless of the division/person filter applied on top.
- The panel has no manual "Refresh" button (Events had one) — it refetches whenever `start`/`end` change, same as the rest of the dashboard. This is a deliberate scope trim: no other Dashboard section has a manual refresh control, and the panel's own filters (division/person) never trigger a refetch since they only narrow already-fetched rows.
- Follow existing formatting/lint conventions; run `npx eslint` and `npx tsc --noEmit` before each commit.

---

### Task 1: Add the People Activity panel to the Dashboard

**Files:**
- Create: `src/components/performance/dashboard/PeopleActivityPanel.tsx`
- Modify: `src/components/performance/GithubDashboardView.tsx:1-21` (imports), `src/components/performance/GithubDashboardView.tsx:366-370` (new section)

**Interfaces:**
- Consumes: `GithubDashboardView`'s existing `start: string`, `end: string`, `division: string`, `personId: string` state (`GithubDashboardView.tsx:51-57`) — no new state added to the parent. Fetches `/api/performance/events?start_date&end_date[&login]`, the same shape as documented in `src/app/api/performance/events/route.ts`.
- Produces: default-exported `PeopleActivityPanel({ start, end, division, personId }: { start: string; end: string; division: string; personId: string })` — a self-contained section body (its own loading/error/empty states), consumed only by `GithubDashboardView.tsx`.

There is no unit-test harness for React components in this repo (`vitest.config.ts` only includes `src/**/*.test.ts`) — this task is verified by running the dev server and checking the rendered page, not by an automated test.

- [ ] **Step 1: Create the panel component**

Create `src/components/performance/dashboard/PeopleActivityPanel.tsx`:

```tsx
"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Props = { start: string; end: string; division: string; personId: string };

type ActivityPerson = {
  login: string;
  name: string;
  userId: number | null;
  division: string | null;
  mapped: boolean;
  mrCreated: number;
  mrApproved: number;
  totalRepos: number;
  totalPushes: number;
  totalEvents: number;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  comments: number;
};

type MrDetail = {
  id: string;
  number: number | null;
  title: string;
  url: string | null;
  repo: string | null;
  state: string | null;
  reviewed: boolean;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  createdDate: string | null;
  closeDate: string | null;
  ageDays: number | null;
};

type ActivityUserDetail = {
  login: string;
  timing: {
    first_mr_created: string | null;
    last_commit_date: string | null;
    last_mr_close: string | null;
    avg_age_days: number | null;
  };
  mrs: MrDetail[];
};

type ApiResponse = {
  success: boolean;
  message?: string;
  summary?: ActivityPerson[];
  detail?: ActivityUserDetail | null;
  meta?: { empty_reason: string | null; unmapped_count: number };
  truncation?: { truncated: boolean; cap: number; oldest_retained: string | null };
};

type SortCol =
  | "name"
  | "mrCreated"
  | "mrApproved"
  | "totalRepos"
  | "totalPushes"
  | "totalEvents"
  | "locRemoved"
  | "locAdded"
  | "locUpdated"
  | "comments";

// Summary columns in display order: [key, header, numeric?].
const COLUMNS: Array<[SortCol, string, boolean]> = [
  ["name", "User", false],
  ["mrCreated", "MR Created", true],
  ["mrApproved", "MR Approved", true],
  ["totalRepos", "Total Repo", true],
  ["totalPushes", "Total Pushes", true],
  ["totalEvents", "Total Events", true],
  ["locRemoved", "LoC Removed", true],
  ["locAdded", "LoC Added", true],
  ["locUpdated", "LoC Updated", true],
  ["comments", "Comment", true],
];

const NUM_FIELDS: Record<Exclude<SortCol, "name">, keyof ActivityPerson> = {
  mrCreated: "mrCreated",
  mrApproved: "mrApproved",
  totalRepos: "totalRepos",
  totalPushes: "totalPushes",
  totalEvents: "totalEvents",
  locRemoved: "locRemoved",
  locAdded: "locAdded",
  locUpdated: "locUpdated",
  comments: "comments",
};

const EMPTY_MESSAGE: Record<string, string> = {
  no_sync: "No GitHub sync yet — connect GitHub and run a sync from Settings.",
  no_activity: "No GitHub activity in this period. Try widening the date range.",
};

const nf = (n: number) => n.toLocaleString();

export default function PeopleActivityPanel({ start, end, division, personId }: Props) {
  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ col: SortCol; dir: "asc" | "desc" }>({ col: "totalEvents", dir: "desc" });
  const [selected, setSelected] = useState<ActivityPerson | null>(null);
  const [detail, setDetail] = useState<ActivityUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ start_date: start });
    if (end) params.set("end_date", end);
    try {
      const res = await fetch(`/api/performance/events?${params}`, { signal: controller.signal });
      const data: ApiResponse = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message ?? "Failed to load people activity.");
        setResp(null);
      } else {
        setResp(data);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [start, end]);

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, start]);

  // Fetch the per-user MR drill-down when a row is selected. Deferred so the
  // effect doesn't setState synchronously (react-hooks/set-state-in-effect).
  const loadDetail = useCallback(
    async (login: string, signal: AbortSignal) => {
      setDetailLoading(true);
      setDetail(null);
      const params = new URLSearchParams({ start_date: start, login });
      if (end) params.set("end_date", end);
      try {
        const res = await fetch(`/api/performance/events?${params}`, { signal });
        const data: ApiResponse = await res.json();
        if (data.success) setDetail(data.detail ?? null);
      } catch {
        // aborted or network error — modal shows the empty state
      } finally {
        if (!signal.aborted) setDetailLoading(false);
      }
    },
    [start, end]
  );

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const t = setTimeout(() => void loadDetail(selected.login, controller.signal), 0);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [selected, loadDetail]);

  function toggleSort(col: SortCol) {
    setSort((prev) =>
      prev.col === col
        ? { col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { col, dir: col === "name" ? "asc" : "desc" }
    );
  }

  // Division/person narrow the already-fetched, already-scoped rows client-side
  // — the events API has no division/person_id params (see Global Constraints).
  const people = useMemo(() => {
    const rows = resp?.summary ?? [];
    return rows.filter(
      (p) => (!division || p.division === division) && (!personId || String(p.userId) === personId)
    );
  }, [resp, division, personId]);

  const sortedRows = useMemo(() => {
    const rows = [...people];
    rows.sort((a, b) => {
      let cmp: number;
      if (sort.col === "name") cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      else cmp = (a[NUM_FIELDS[sort.col]] as number) - (b[NUM_FIELDS[sort.col]] as number);
      return sort.dir === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [people, sort]);

  const emptyReason = resp?.meta?.empty_reason ?? null;
  const truncation = resp?.truncation?.truncated ? resp.truncation : null;
  const unmappedCount = people.filter((p) => !p.mapped).length;

  const sortableTh = (col: SortCol, label: string, align: "left" | "right", pad = "px-3") => (
    <th key={col} className={`${pad} py-2 font-semibold ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => toggleSort(col)}
        className={`inline-flex items-center gap-1 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded ${
          align === "right" ? "flex-row-reverse" : ""
        } ${sort.col === col ? "text-slate-700" : ""}`}
      >
        {label}
        <span className="text-[9px] text-slate-400">
          {sort.col === col ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05),0_8px_24px_-12px_rgba(15,23,42,0.12)]">
      {error && <div className="px-6 py-8 text-sm text-red-600">{error}</div>}

      {!error && truncation && (
        <div
          className="mx-4 mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          role="status"
        >
          <p className="font-medium">This period has more activity than one read returns.</p>
          <p className="mt-1 text-amber-800">
            Capped at {truncation.cap.toLocaleString()} rows, newest first
            {truncation.oldest_retained ? `, back to ${truncation.oldest_retained.slice(0, 10)}` : ""}.
            Events before that are missing from these counts — narrow the date range to see them.
          </p>
        </div>
      )}

      {!error && emptyReason && (
        <div className="px-6 py-12 text-center text-sm text-slate-500">
          {EMPTY_MESSAGE[emptyReason] ?? "No data for this period."}
        </div>
      )}

      {!error && !emptyReason && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-5 pb-3">
            <span className="text-xs text-slate-500">{people.length} contributors · click a row for details</span>
            {unmappedCount > 0 && (
              <span className="text-xs text-slate-400">
                {unmappedCount} not linked to a roster member — map in Settings → Team roster → GitHub mapping.
              </span>
            )}
          </div>
          <div className="overflow-x-auto border-t border-slate-100">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                <tr className="border-b border-slate-100">
                  {COLUMNS.map(([col, label, numeric], i) =>
                    sortableTh(col, label, numeric ? "right" : "left", i === 0 ? "px-4" : "px-3")
                  )}
                </tr>
              </thead>
              <tbody className={loading ? "opacity-50" : ""}>
                {sortedRows.map((p) => (
                  <tr
                    key={p.login}
                    onClick={() => setSelected(p)}
                    className="border-b border-slate-50 hover:bg-indigo-50/50 cursor-pointer"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{p.name}</span>
                      {p.division && <span className="ml-2 text-xs text-slate-400">{p.division}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.mrCreated)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.mrApproved)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.totalRepos)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.totalPushes)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-slate-900">
                      {nf(p.totalEvents)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-rose-600">{nf(p.locRemoved)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-emerald-700">{nf(p.locAdded)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.locUpdated)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.comments)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-6 py-3 text-xs text-slate-400">
            MR Approved = the person&rsquo;s own MRs that received a review. Total Pushes = commits. LoC
            Updated = lines rewritten (min of additions/deletions per MR). Line counts come from MRs.
          </p>
        </>
      )}

      {selected && (
        <PeopleActivityDetailModal
          person={selected}
          detail={detail}
          loading={detailLoading}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2">
      <div className="text-lg font-bold text-slate-900 tabular-nums">{value}</div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

function PeopleActivityDetailModal({
  person,
  detail,
  loading,
  onClose,
}: {
  person: ActivityPerson;
  detail: ActivityUserDetail | null;
  loading: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div className="mt-8 w-full max-w-5xl rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-6 py-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              {person.name}
              {person.userId != null && (
                <Link
                  href={`/performance/people/${person.userId}`}
                  className="ml-2 text-sm font-normal text-indigo-600 hover:underline"
                >
                  full profile →
                </Link>
              )}
            </h3>
            <div className="text-xs text-slate-500 mt-0.5">
              @{person.login}
              {person.division && ` · ${person.division}`}
              {!person.mapped && " · not linked to a roster member"}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="px-6 py-4 space-y-4">
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            <Stat label="MR Created" value={nf(person.mrCreated)} />
            <Stat label="MR Approved" value={nf(person.mrApproved)} />
            <Stat label="Total Repo" value={nf(person.totalRepos)} />
            <Stat label="Total Pushes" value={nf(person.totalPushes)} />
            <Stat label="Total Events" value={nf(person.totalEvents)} />
            <Stat label="LoC Added" value={nf(person.locAdded)} />
            <Stat label="LoC Removed" value={nf(person.locRemoved)} />
            <Stat label="LoC Updated" value={nf(person.locUpdated)} />
            <Stat label="Comments" value={nf(person.comments)} />
            <Stat label="Avg MR age (d)" value={detail?.timing.avg_age_days ?? "—"} />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-500">
            <span>
              First MR created: <strong className="text-slate-700">{detail?.timing.first_mr_created ?? "—"}</strong>
            </span>
            <span>
              Last commit: <strong className="text-slate-700">{detail?.timing.last_commit_date ?? "—"}</strong>
            </span>
            <span>
              Last MR close: <strong className="text-slate-700">{detail?.timing.last_mr_close ?? "—"}</strong>
            </span>
          </div>

          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <div className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-50 border-b border-slate-100">
              Merge requests {detail ? `(${detail.mrs.length})` : ""}
            </div>
            {loading ? (
              <div className="px-4 py-10 text-center text-sm text-slate-400">Loading…</div>
            ) : !detail || detail.mrs.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-slate-400">
                No merge requests created in this period.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[50vh]">
                <table className="w-full text-sm whitespace-nowrap">
                  <thead className="text-[11px] uppercase tracking-wide text-slate-500 sticky top-0 bg-white">
                    <tr className="border-b border-slate-100">
                      <th className="px-3 py-2 text-left font-semibold">Id</th>
                      <th className="px-3 py-2 text-left font-semibold">Title</th>
                      <th className="px-3 py-2 text-left font-semibold">Repo</th>
                      <th className="px-3 py-2 text-left font-semibold">State</th>
                      <th className="px-3 py-2 text-center font-semibold">Reviewed</th>
                      <th className="px-3 py-2 text-right font-semibold">Added</th>
                      <th className="px-3 py-2 text-right font-semibold">Removed</th>
                      <th className="px-3 py-2 text-right font-semibold">Updated</th>
                      <th className="px-3 py-2 text-left font-semibold">Created</th>
                      <th className="px-3 py-2 text-left font-semibold">Closed</th>
                      <th className="px-3 py-2 text-right font-semibold">Age (d)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.mrs.map((m) => (
                      <tr key={m.id} className="border-b border-slate-50 hover:bg-slate-50/60">
                        <td className="px-3 py-2 tabular-nums text-slate-500">{m.id}</td>
                        <td className="px-3 py-2 max-w-[280px] truncate">
                          {m.url ? (
                            <a href={m.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
                              {m.title}
                            </a>
                          ) : (
                            m.title
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-500">{m.repo ?? "—"}</td>
                        <td className="px-3 py-2 text-slate-500 capitalize">{m.state ?? "—"}</td>
                        <td className="px-3 py-2 text-center">{m.reviewed ? "✓" : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{nf(m.locAdded)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-rose-600">{nf(m.locRemoved)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{nf(m.locUpdated)}</td>
                        <td className="px-3 py-2 text-slate-500">{m.createdDate ?? "—"}</td>
                        <td className="px-3 py-2 text-slate-500">{m.closeDate ?? "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{m.ageDays ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Typecheck the new file**

Run: `npx tsc --noEmit`
Expected: PASS — no errors from the new file (it isn't imported anywhere yet, but it must still stand alone type-clean).

- [ ] **Step 3: Wire the panel into `GithubDashboardView.tsx`**

In `src/components/performance/GithubDashboardView.tsx`, add the import alongside the existing dashboard subcomponent imports (after line 19, `import { TaskSummaryTable } from "./dashboard/TaskSummaryTable";`):

```tsx
import { TaskSummaryTable } from "./dashboard/TaskSummaryTable";
import PeopleActivityPanel from "./dashboard/PeopleActivityPanel";
```

Then insert a new section between "Work summary" and "Bottom analytics". Find this exact block (currently lines 366-370):

```tsx
            </div>
          </section>

          {/* Bottom analytics — 3 columns */}
          <section aria-labelledby="analytics-heading">
```

Replace it with:

```tsx
            </div>
          </section>

          {/* People activity — per-person GitHub stats, folded in from the
              retired /performance/events page. Own fetch, own loading state;
              filtered to the toolbar's division/person selection client-side. */}
          <section aria-labelledby="people-activity-heading">
            <SectionLabel>
              <span id="people-activity-heading">People activity</span>
            </SectionLabel>
            <PeopleActivityPanel start={start} end={end} division={division} personId={personId} />
          </section>

          {/* Bottom analytics — 3 columns */}
          <section aria-labelledby="analytics-heading">
```

- [ ] **Step 4: Typecheck and lint**

Run: `npx tsc --noEmit`
Expected: PASS

Run: `npx eslint src/components/performance/dashboard/PeopleActivityPanel.tsx src/components/performance/GithubDashboardView.tsx`
Expected: PASS (no errors/warnings)

- [ ] **Step 5: Manually verify in the browser**

Start the dev server and open `/performance/dashboard`. Confirm:
- A new "People activity" section renders below "Work summary" and above "Analytics", showing the same per-person columns (MR Created, MR Approved, Total Repo, Total Pushes, Total Events, LoC Removed/Added/Updated, Comment) that `/performance/events` used to show.
- Clicking a column header toggles sort direction (arrow flips, rows reorder).
- Clicking a row opens the drill-down modal with the stat tiles and per-MR table; the "full profile →" link goes to `/performance/people/{userId}`; Escape and the ✕ button close it.
- Picking a division pill in the toolbar narrows the People activity table to that division's rows (and the KPI/chart sections above it, unchanged).
- Picking a specific person in the toolbar's person dropdown narrows the table to that one row.
- Changing the date range (Apply) refetches and updates the table's numbers.
- With no GitHub sync / no activity in range (if reachable in your dev data), the section shows the same empty-state copy Events used to show, not a crash.

- [ ] **Step 6: Commit**

```bash
git add src/components/performance/dashboard/PeopleActivityPanel.tsx src/components/performance/GithubDashboardView.tsx
git commit -m "$(cat <<'EOF'
feat: fold Events' people-activity table into the Dashboard

Adds a "People activity" section to /performance/dashboard, reusing the
unchanged /api/performance/events route, ahead of retiring the
standalone /performance/events page.
EOF
)"
```

---

### Task 2: Retire the standalone Events page and nav entry

**Files:**
- Modify: `src/lib/nav.ts:37-44`
- Modify: `src/lib/nav.test.ts` (new test)
- Modify: `src/app/(authenticated)/performance/events/page.tsx` (→ redirect)
- Delete: `src/components/performance/EventsView.tsx`

**Interfaces:**
- Consumes: the `redirect` pattern already used by `src/app/(authenticated)/performance/people/page.tsx` (`redirect("/performance/workload")`), and the "no longer lists a standalone X item" test pattern already used in `src/lib/nav.test.ts:29-33` for the People merge.
- Produces: nothing consumed by later tasks — this is the final task.

- [ ] **Step 1: Write the failing nav test**

In `src/lib/nav.test.ts`, add a new `it` block inside the existing `describe("buildNav", ...)`, after the "no longer lists a standalone People item" test (after line 33):

```ts
  it("no longer lists a standalone Events item", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "engineering");

    expect(engineering?.items.some((item) => item.href === "/performance/events")).toBe(false);
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: FAIL — `buildNav` still includes the `{ label: "Events", href: "/performance/events", ... }` item.

- [ ] **Step 3: Remove the Events nav entry**

In `src/lib/nav.ts`, replace lines 37-44:

```ts
  if (canViewEngineeringSections(role)) {
    engineeringItems.push(
      { label: "Dashboard", href: "/performance/dashboard", hint: "SCM metrics (PRs, commits)" },
      { label: "Workload", href: "/performance/workload", hint: "Capacity by squad & project" },
      { label: "Events", href: "/performance/events", hint: "GitHub activity per person" },
      { label: "Trends", href: "/performance/trends", hint: "Performance trend section" }
    );
  }
```

with:

```ts
  if (canViewEngineeringSections(role)) {
    engineeringItems.push(
      { label: "Dashboard", href: "/performance/dashboard", hint: "SCM metrics (PRs, commits)" },
      { label: "Workload", href: "/performance/workload", hint: "Capacity by squad & project" },
      { label: "Trends", href: "/performance/trends", hint: "Performance trend section" }
    );
  }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: PASS

- [ ] **Step 5: Turn the Events page into a redirect**

Replace the full contents of `src/app/(authenticated)/performance/events/page.tsx`:

```tsx
import { redirect } from "next/navigation";

export default function PerformanceEventsPage() {
  redirect("/performance/dashboard");
}
```

- [ ] **Step 6: Delete the now-unused Events client component**

```bash
rm src/components/performance/EventsView.tsx
```

- [ ] **Step 7: Confirm nothing else imports the deleted component**

Run: `grep -rn "EventsView" src --include=*.ts --include=*.tsx`
Expected: no matches (the only prior reference, the old `events/page.tsx` import, was just replaced in Step 5).

- [ ] **Step 8: Full verification pass**

Run: `npx vitest run`
Expected: PASS — all suites green, including the untouched `src/app/api/performance/events/route.test.ts` and `src/lib/performance/events.test.ts`.

Run: `npx tsc --noEmit`
Expected: PASS

Run: `npx eslint`
Expected: PASS

- [ ] **Step 9: Manually verify in the browser**

Start the dev server. Confirm:
- The top nav's Engineering group no longer shows an "Events" link (only Dashboard, Workload, Trends alongside Team Performance / Leaderboard as applicable to your role).
- Navigating directly to `/performance/events` redirects to `/performance/dashboard`.
- `/performance/dashboard` still shows the "People activity" section from Task 1, working exactly as verified there.

- [ ] **Step 10: Commit**

```bash
git add src/lib/nav.ts src/lib/nav.test.ts "src/app/(authenticated)/performance/events/page.tsx" src/components/performance/EventsView.tsx
git commit -m "$(cat <<'EOF'
refactor: retire the standalone /performance/events page

Its table now lives in Dashboard's "People activity" section (previous
commit). Redirects /performance/events to /performance/dashboard and
drops the separate nav entry.
EOF
)"
```
