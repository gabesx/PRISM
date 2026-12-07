# PR #254 release-readiness review: TCMS in Quality Coverage

Scope: data correctness and release readiness only. No new features, no merge, no deploy. Every confirmed defect below was fixed on `feat/quality-coverage-tcms`.
Method: read the code and te-tcms's own source, re-pulled raw TCMS data (read-only GETs, all pages, all 165 run details), re-computed the figures with a **separate** implementation, and replayed the app on the production snapshot DB with live TCMS.

## Recommendation: **GO to merge, conditional on two owner decisions; NO-GO for enabling in production until the decisions below are made**

The first review's code would have been a **NO-GO**: it silently read 25 of 166 test runs. That is fixed and covered by tests that fail if it returns. The remaining blockers are decisions (token exposure, convention for the link), not code.

## Confirmed findings (all fixed unless stated)

| # | Severity | Finding | Evidence | Fix |
|---|---|---|---|---|
| F1 | **Critical** | `GET /api/test-runs` is server-paginated (default 25). The loader read page 1 only: **25 of 166 runs**, silently. My earlier report and `docs/ops/tcms-api.md` wrongly said te-tcms has no pagination. Execution progress was understated (104 cases with a result; correct 707) and the run window wrong (started 2026-09-24; correct 2025-08-11). | te-tcms `src/app/api/test-runs/route.ts`; live `meta: {total: 166, totalPages: 7}`; independent recount 707 vs 181 with first 25 runs | Client exposes the response's `meta` and allows `page`/`pageSize`; loader pages at 100 against `meta.totalPages`, dedupes shifted rows, and reports "TCMS reports N runs but only M could be listed" when short. Docs corrected |
| F2 | High | `paused` runs (a real te-tcms status) were ignored although they hold results | te-tcms schema: `pending, in_progress, paused, completed, aborted` | `paused` counts like in progress |
| F3 | High | Latest-result dating: an unfinished run was dated by when it started, but its results are entered later, so an older completed run could wrongly win | Run detail has `updatedAt` | Unfinished runs are dated by `updatedAt` (completed: `completedAt`); tie-break by run id; test with a paused run |
| F4 | High | **The deprecated convention is not supported by TCMS data.** te-tcms has no deprecated status; `temp-deprecated` is a free-text label on 599 cases, all in one squad, and **86 of them are in runs with 566 passed rows**: they are actively executed. Excluding them removed real evidence on a guess | Label audit + run rows | No longer excluded. They count, are flagged ("N labelled deprecated"), and the page says so. Definitions updated |
| F5 | Medium | A restricted viewer was told TCMS-wide counts through the incomplete-data notices ("1 of 24 runs", "23 cases with no readable key") | Route test | Restricted viewers get one generic notice without counts |
| F6 | Medium | When requirement coverage was unavailable the section returned the **full list of TCMS projects** to any viewer | Code review | Never returns projects in that state |
| F7 | Medium | If every run detail failed, execution coverage showed **0 executed** (flagged Incomplete) instead of Unknown | Code review + test | Execution becomes Unknown; no outcome bar; rows say "Unknown (no run result readable)" |
| F8 | Medium | Cache key used the first 30 characters of the TCMS address, so two different TCMS paths could share one cached snapshot | Test: `/tcms` vs `/tcms-staging` | Key is a SHA-256 of the whole address |
| F9 | Medium | A past `asOf` date mixed today's TCMS results with past Jira figures | Code review | TCMS is not read and not shown for a past as-of date, with the reason |
| F10 | Medium | The "Observed" badge tooltip said "Read directly from Jira" on TCMS figures | UI | TCMS-specific tooltip |
| F11 | Low | Labels let "execution coverage" be read as three different things | UI review | Tiles and panels now read "Requirement coverage: has a TCMS test case", "Execution evidence: a linked test ran", "TCMS suite execution progress (not requirement coverage)"; the Jira tiles are unchanged |
| F12 | Low | Run-detail cap of 100 was too low for 166 runs | Real data | Cap 300 (cold build ~2.3 s on 165 runs, ~0.12 s cached), flagged when exceeded |
| F13 | Low | Key pattern had no token boundaries (`CVE-2024-1234`, `PRE-OD-12` would match) | Audit | Whole-token pattern; identical results on all 2,144 real values |

## Audit results by question

1. **Jira-key parsing.** All 2,144 filled values re-parsed: 1,770 single keys, 351 lists (up to 6 keys), 23 browse URLs, **0** with duplicates inside one field, **0** unreadable, 0 lower-case-only. The old and the stricter pattern agree on every real value. Unit tests cover URLs, lists, duplicates, invalid and embedded forms, other-project keys. Unmatched requirements: 469 of 619 have no TCMS case and are counted as such; 1,923 in other projects are "not measured". One TCMS key (`CSE-3726`) is not in the Jira snapshot (moved/renamed/deleted): it matches nothing.
2. **Latest result, deterministic.** Rule: real results only (`passed, failed, blocked, skipped, retest`; `untested`/`in_progress` are not results); the run instant (completed, else last update, else start, else creation), then run id. Tested for input-order independence, ties, later-untested not hiding an earlier pass, deleted/aborted/pending runs ignored, paused included, unknown status kept as Other. Independent recompute agrees with the app on all 619 rows.
3. **Deprecated.** See F4. Not supported by TCMS data; no longer used to exclude. Impact on prod figures today: none on the requirement counts (no requirement is linked only by labelled cases; 0 requirements affected), +~140 cases in the progress base.
4. **Reconciliation (read-only).** Independent script from raw TCMS JSON + the app's eligible-requirement list: **619 in reach, 1,923 out of reach, 150 with a case, 2 with execution evidence, 0 mismatches over 619 rows**, outcome distribution equal (no case 469, not executed 148, passed so far 1, all passed 1, failed 0). The 2 are `OD-3332` (18 cases, 17 passed, 1 skipped; run 209) and `OD-3590` (14 of 14 passed; run 202). Why so few: of 707 cases with a result only **49 carry a Jira key** (32 name an eligible Story, 17 name other issues); 658 results are on cases with no key. This is a data-practice finding, not a bug.
5. **Restricted-user inference.** Verified in unit tests and **live** with real restricted users on the snapshot: user 18 saw 2 requirements and projects `AO, CSE` only; user 23 `AO, OD` only; TCMS-wide progress `restricted` for all; incomplete notices without counts. No case ids, titles, run counts or global totals reach a restricted response (asserted by serializing the whole response). A restricted viewer can learn that TCMS has cases for a project **of a requirement they can see**; that is their own scope.
6. **15-minute cache.** The cache holds TCMS data unscoped and server-side only; scoping happens afterwards per request from the viewer's requirements, so one user's view cannot leak into another's (route tests: two viewers, same cache). Key = hash of the whole TCMS address (F8), so projects/environments do not share entries. Not keyed by token: TCMS's visible data does not depend on the token's owner for these endpoints, but a token change keeps the old copy for up to 15 minutes (accepted; the refresh button or restart clears it). Past `asOf` is not mixed (F9).
7. **Failure handling.** Tested: not configured, invalid, unauthorized, forbidden, timeout, unreachable (no earlier copy: stated reason; with an earlier copy: stale with age and reason), run list unreadable (design still shown, execution Unknown), some runs unreadable (partial), all runs unreadable (Unknown, F7), a page of the run list failing or the page cap (partial with TCMS's own total, F1), malformed rows (dropped), no `meta` (one complete page), slow first build (warming). The test-case list is one unpaginated response (3,982 rows, 1.36 MB, cap 25 MB; over-cap is `too_large`, never partial).
8. **Labels.** See F11/F10. Three separately named concepts on the page: requirement coverage (has a TCMS case), execution evidence (a linked test ran to a result), suite execution progress (not requirement coverage). Each carries a definition under "How these numbers are made".

## Corrected numbers (production snapshot + live TCMS, 2026-11-23)

| Figure | Value |
|---|---|
| Requirements TCMS can speak for | 619 (AO, CSE, GROWPAY, OD) |
| Requirement coverage (has a TCMS test case) | 150 of 619 (24.2%) |
| Execution evidence (a linked test ran) | 2 of 619 (0.3%) |
| Suite progress: cases with a result | 707 of 3,982 (17.8%) |
| Pass rate of latest results | 666 of 668 (99.7%); 2 failed, 39 skipped |
| Runs | 166 listed, 165 can carry results, window 2025-08-11 to 2026-11-20 |
| Cold / warm load | 2.3 s / 0.12 s |

## Remaining risks

1. **Token exposure** (unchanged, owner decision): production needs `TCMS_KEY` in the web container or saved encrypted in Settings; the token is a personal, overprivileged credential (`docs/ops/tcms-api.md`).
2. **The link is human-typed free text.** 54% of cases carry it; execution linkage is 49 of 707 result cases. The page is honest about it, but the numbers will look low until QA records keys on run cases.
3. **Cache is per process in production** (no Upstash configured). A restart or a second instance re-reads TCMS (≈2 s, 170 requests, 3 at a time).
4. **Run results have no per-case timestamp** in the API; a case's "latest" is dated by its run. A case edited long after its run completed is still dated by that run.
5. TCMS is reachable only while the host's VPN session is up (documented); the page shows a stated unavailable state otherwise.
6. `next build` and the DB tests: the build passed on the final tree; the DB-backed quality tests were not re-run after the review fixes because no query or schema changed (they passed before: 90).

## Required before enabling in production (owner)

- Decide how the `TCMS_KEY` reaches the container (or save it in Settings), knowing it is overprivileged.
- Confirm the requirement link convention (typed Jira key on the case) and that the 150/619 and 2/619 figures are the intended reading.

## Optional improvements (not done, out of scope)

- A dedicated "covers requirement" field or mapping in TCMS, and Jira key on run results.
- Per-run detail caching by `completedAt` so a rebuild reads only new runs.
- Redis provisioning (no code change needed).

## Exact tests and evidence

- `npx tsc --noEmit`: pass. `npx eslint`: 0 errors, 8 pre-existing warnings (none in changed files).
- `npx vitest run`: **6,134 passed, 24 skipped, 0 failed** (363 files).
- New or changed suites: `tcmsEvidence.test.ts` (pure model, incl. "review fixes"), `integrations/tcms/evidence.test.ts` (27: pagination of 166 runs, page failure, no meta, shifted rows, paused, cap 300, all details failing, shared-prefix cache key, cache/stale/pause/warming), `integrations/tcms/client.test.ts` (meta, page allowlist), `coverage/tcms/route.test.ts` (scoping, restricted notices, past as-of, refresh), `coverage/tcms.test.tsx` (all states, labels, Unknown execution), `phase6.authorization.test.ts` (matrix), importer allowlist and API catalog guards.
- Mutation checks, each caught: first page only (2 failures), truncated cache key (1), latest-result ordering, project reach, and the earlier deprecated rule.
- `next build` on the final tree: pass; route table includes `/api/performance/quality/coverage/tcms`.
- Reconciliation: independent recompute vs app, 619/619 rows equal; source traces for `OD-3332` and `OD-3590`.
- Live: local build + prod snapshot DB + live read-only TCMS; restricted users 18, 21, 16, 23 checked (their local passwords were set for the check and reset to NULL afterwards; the DB is the local snapshot copy).
- Nothing in production or TCMS was modified; TCMS access was GET only.
