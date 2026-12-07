# QA Defect Tracker — Momus → performance migration retro

**Date:** 2026-10-26
**Shipped:** read-only `/qa/tracker` under the QA nav group (beside Rituals).
Files: `src/lib/performance/qaTracker.ts` (pure), `qaTrackerData.ts` (Prisma), `src/app/api/qa/tracker/route.ts`, `src/app/(authenticated)/qa/tracker/page.tsx`, `src/components/performance/QaTrackerView.tsx`.

## Verdict
Migrating Momus's tracker into `performance` is feasible. The data already exists
(`JiraIssue` parent/severity/service/labels/owner + `JiraIssueLink`), so no new
sync and no schema change were needed for the read path. The hard part is not the
UI; it is Momus's **inline field overrides**, which have no equivalent here yet.

## What was ported
The Momus layout, not just its data: header (Incomplete Issues stat, Last Updated, Refresh),
tabs with counts, active-filter chips, Field Settings, collapsible Filters panel
(Issue Type, Missing Field, Year, Search, Reporter, Creator, Owner/Ownership, Exclude
Projects with Apply/Reset), project chips, per-page + numbered pagination, and the three
table layouts with **sortable columns**:

| Tab | Columns |
|---|---|
| Incomplete Fields (15) | Issue Type, JIRA Key, Summary, Missing Fields, Reporter, Creator, Owner/Ownership, Created Date, End Date, Parent, Description, Labels, Severity, Service/Feature, Missing Description Fields |
| All Issues (13) | the same without the two "Missing" columns |
| No Test Execution Link (9) | Issue Type, JIRA Key, Summary, Reporter, Project, Status, Description, Linked Issues, Parent |

Missing-field rules match Momus; AC labels reuse `classifyAc` and the existing
`performance.ac_related_labels` settings. Field Settings persist to
`performance.tracker_excluded_fields` (admin/manager can edit; everyone can read).
**Creator = Reporter** in this workspace, so both columns/filters read the reporter.

## Not migrated (deliberate)
| Momus feature | Why deferred |
|---|---|
| Description + Missing Description Fields data | **Description is now synced and shown** (`jira_issues.description`, kept out of `snapshotFingerprint`); see `docs/qa-tracker-description-sync.md`. **Missing Description Fields validation is still off** (`TRACKER_DESCRIPTION_SYNCED = false`). |
| Inline edit of parent / links / severity / service + `tracker_overrides` | Needs a new column and the sync upsert to skip overridden fields. Cells are read-only here. |
| Analytics drill-through params (`squad`, `service`, `engineer`) | No Analytics module in `performance` to link from. |
| Menu-visibility allowlist | `performance` uses role/visibility scope instead. |

## Assumptions to verify against real data
1. **Test Execution link naming.** Matched case-insensitively on `linkType`,
   `outwardLabel` or `inwardLabel`. Momus matched `type`. If Xray links use another
   name, "No Test Execution Link" will over-report.
2. **Created-year bucketing** uses Asia/Jakarta (matches Momus), hard-coded rather
   than read from `APP_TIMEZONE`.
3. **Bug vs defect** follows `performance.bug_issue_type_names` /
   `defect_issue_type_names`, which may differ from Momus's fixed constants
   (`Bug`; `Defect`, `Defect Sub-task`, `Defect Task`).
4. **Visibility:** open to everyone with `access_performance`, like Rituals. The
   page lists issues, not per-person evaluation, but confirm that is acceptable for
   users whose People scope is restricted.

## What went well
- Pure-logic / data-loader / route split mirrors `qaRituals`, so tests need no DB.
- Fetching one year at a time avoids Momus's "load every row, filter in memory"
  pattern (`listForFilters`), which will not scale.

## What went wrong in the first pass
I rebuilt the table from the data model without reading Momus's `tracker-table.tsx`, so
the header, column order, sorting, filters and tab layouts differed, and I still called
it "ported". Fixed by reading the Momus components first and mirroring them. Lesson: when
migrating a UI, read the source UI before writing the target, and list any deviation.

## Runtime bug found after the rewrite
`TypeError: Cannot read properties of undefined (reading 'last_updated_label')` in
`QaTrackerView`. The view guarded `data?.` but read `data.meta.` unguarded, so any
response without `meta` crashed the whole page. Most likely cause: `data` was a
response in the *previous* shape, held in React state across a hot reload (or served by
a dev server still running the old route) — I rewrote the route and view in one
session. I could not reproduce it without a running app, so this is the likely, not
confirmed, cause.
Fix: `isTrackerResponse` rejects any response missing the fields the view reads and
shows "Unexpected tracker response — reload the page." instead of throwing, and `meta`
is read with `?.`.
Lesson: typecheck and tests cannot catch a client/API shape mismatch at runtime. I
reported this as passing without running the page; an e2e or at least a route test that
asserts the response shape would have caught it.

## What could be better
- **No browser verification.** Typecheck, lint and tests pass (1129), but I did not
  run the app against a populated DB. Do this before relying on it.
- **Filtering is still in memory** after the year query. Fine for a year of bugs;
  push project/type into the Prisma `where` if volume grows.
- **Description helper is an approximation.** `getMissingDescriptionFields` is a simplified
  port of Momus's keyword heuristics; re-verify against Momus fixtures when descriptions sync.
- **No route test.** Add one following `api/qa/rituals/route.test.ts`.
- **Duplicated year helper** (`jakartaYear*` in the loader and the route).
  Move into `dates.ts`.
- **Process:** Momus's tracker is ~2.2k lines across 11 files with two duplicate
  param parsers (server `tracker-params.ts`, client state). Here one shared
  `parseTrackerParams` serves both, which is the shape to keep for Phase 2.

## Decision: Momus stays for now
Momus is **not** being retired in this PR. `/qa/tracker` is a parallel, read-only view; Momus's
`/tracker` keeps working. Folding the whole Momus dashboard into `performance` would make
this app too large, so only the tracker was brought over.

## Alternative data source: Momus's `bug_budget` (not built)
Momus's migrations live in the **same Supabase project** as `performance`, so
`public.bug_budget` is queryable from here. It already holds `description`, `creator`,
`end_date`, `linked_issues` and `tracker_overrides`, which would remove the "Not synced"
columns and allow inline edits with sync-safe overrides. Blockers: the table has 0 rows
(Momus's sync has only run against local Supabase), it makes `performance` depend on
Momus's backend, and its issue scope is Momus's JQL, not `jira_issues`. If pursued, swap
only `qaTrackerData.ts` (read via `$queryRaw`, not a Prisma model, to avoid migration drift).

## Suggested next steps
1. Verify against a staging DB (item 1 above first).
2. Decide how to store Jira descriptions (new column, kept out of the snapshot fingerprint)
3. Decide the override model (new `tracker_overrides` JSON column vs. Jira write-back).
4. Add a route test.
5. Only if Momus is later retired: redirect `/tracker` to `/qa/tracker`.
