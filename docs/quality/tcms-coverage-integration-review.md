# TCMS in Quality Coverage: review report

> **Superseded in part by the release-readiness review (`tcms-coverage-release-readiness.md`).** A later review found that te-tcms paginates its run list (this report read only the newest 25 of 166 runs) and that the "deprecated" label is not a supported convention (those cases are run). Both are fixed; the figures, the deprecated rule and the denominators quoted below are corrected there and in the current code. Where the two disagree, the readiness report is right.

Branch `feat/quality-coverage-tcms`, draft PR, not merged, not deployed. Page: `/performance/quality/coverage`.

## Executive summary

Quality Coverage now has a **separate, clearly labelled TCMS section**. It shows (1) which eligible Jira requirements are named by a TCMS test case and what the latest result of those tests is, and (2) how much of the TCMS suite has been run. The existing Jira-based design and execution coverage is **unchanged and not mixed with it**.

What the real data said, and why the design looks the way it does:

- TCMS **can** be linked to requirements. Each TCMS test case has a free-text Jira key field. 2,144 of 3,982 cases (54%) fill it; 150 distinct Stories are named. So the mapping is real, explicit and typed by people, not invented. It is messy: 351 values are lists and 23 are browse URLs, so keys are *read* out with a fixed pattern and never guessed.
- The link is **thin on the execution side**. Only 54 of 1,016 run-case rows carry a Jira key, so on the production snapshot **2 of 619** requirements in TCMS-covered projects have a linked test with a result. That is the honest number; it is shown as such, not smoothed.
- Regression-run statistics are **not** used as requirement coverage. They stay on the Regression Report page.

Today, on the prod snapshot: Jira design coverage is *Unknown* (no test-case evidence in Jira at all), so TCMS is the **only** source of design coverage: 150 of 619 (24%) for the projects TCMS covers.

## Architecture and source of truth

| Question | Source | Why |
|---|---|---|
| Requirements, defects, delivery, scope | Jira (unchanged) | Existing, viewer-scoped SQL |
| Which test cases exist | TCMS test cases | Only source of test cases (Jira has none mapped) |
| Which requirement a case tests | The Jira key typed on the TCMS test case, matched to the **exact** issue | Explicit; validated: 150/150 matched keys that are Stories exist in Jira |
| What happened when it ran | Latest result per test case across TCMS runs | Same case appears in 120 of 203 executed cases across runs; counting runs would double count |
| Execution progress of the TCMS suite | TCMS runs, not tied to requirements | Labelled *progress*, never *coverage* |

Rules that fall out of the data:

1. **Latest result**: the most recent run (completed, else started, else created; run id breaks ties) in which the case has a real result. A run where the case is still `untested` or `in_progress` is not a result and never hides an earlier pass or failure. Aborted, pending and deleted runs are ignored. An unknown status (the live service returns `in_progress`, which its own enum omits) is kept as *Other*, never executed.
2. **Executed** means latest result passed or failed (same as the report-based figures). Blocked, skipped, retest, other are not executed.
3. **Denominator**: eligible requirements the viewer can see, **in projects TCMS names** (OD, CSE, AO, GROWPAY in prod). Requirements in other projects (1,923 here) are reported as *not measured*, never as untested: TCMS having no cases for DA says nothing about DA's tests.
4. **Five outcomes partition the denominator**: no TCMS test case, not executed, passed so far (not all run), has a failed test, all linked tests passed.
5. **Deprecated label**: **not** used to exclude (corrected in review). te-tcms has no deprecated status and the 599 labelled cases are run (86 of them, 566 passed rows). They count and are flagged.
6. **No inferred relationships**: a case on an Epic covers nothing beneath it; a case on a Jira *Test Execution* issue (7 keys, 101 cases) is not matched through to a story; a case with no readable key links to nothing, and the page counts those.

### Before / after metric definitions

| Figure | Before | After |
|---|---|---|
| Design coverage (Jira) | Unknown on prod (no test-case refs) | **Unchanged** |
| Execution coverage (Jira) | 15 of 2,542 executed (0.6%) | **Unchanged** |
| TCMS requirement design coverage | not present | with an active TCMS case / eligible visible requirements in TCMS projects: 150 of 619 (24%) |
| TCMS requirement execution coverage | not present | with a linked case whose latest result is passed or failed / same denominator: 2 of 619 (0.3%) |
| TCMS execution progress | not present | cases with a latest result / cases TCMS lists: **707 of 3,982 (17.8%)** after the pagination fix (was wrongly 104 of 3,383); pass rate of latest results 666 of 668 |

Each is defined in "How these numbers are made" (Formula, Numerator, Denominator, Eligibility, Exclusions, Evidence, Limitation).

## Authorization and data visibility

TCMS data is **not viewer-specific**, so the guarantee is in how it is joined:

- The cache holds the snapshot **unscoped, server-side only**. It never reaches a browser as-is.
- It reaches a viewer only **matched to the requirements that viewer's scope loaded** (`loadCoverageInput`). A restricted viewer gets counts for their requirements only; test asserts a requirement visible to someone else never appears anywhere in the response (`coverage/tcms/route.test.ts`).
- TCMS-wide **execution progress is for unrestricted viewers only** (same rule as report snapshots); a restricted viewer gets a sentence and no figures.
- The project list is limited to projects of requirements the viewer can see (found and fixed during review: it first listed all TCMS projects).
- The drilldown (`kind=tcms-requirements`) keeps `quality.view_evidence`. No TCMS titles, steps or comments are kept or returned.
- The token is never read by the browser; all calls are server-side through the existing client (GET-only allowlist, shared concurrency cap of 3 and cool-down).
- Permissions, roles and security policy are unchanged. The importer allowlist test for the TCMS integration was extended by name (two routes, their test, one pure model for a type); this is the one guard test I changed and is called out for review.

## Caching, freshness and failure behaviour (the "redis/cache" request)

Reuses the repository's existing read-through cache (`cached()` in `lib/performance/cache.ts`): **per-process memory, plus Upstash Redis when `UPSTASH_REDIS_REST_URL/TOKEN` are set** (shared across instances, gzip over 800 KB). Production does not set them today, so it runs on memory; **no Redis was provisioned or configured** (that is an operations decision, below). The page states which store is in use.

- TTL 15 minutes. One build = the case list + the run list read page by page + one detail call per run that can hold results, capped at 300 (165 on prod: ~2.3 s cold, 0.12 s warm). Never one call per requirement or page view. Concurrent views coalesce into one build.
- A failed build is never cached. The **last good copy is served marked stale** with its age and the reason. After a failure TCMS is not retried for 60 s, so an outage cannot cost every page view a timeout.
- A cold build still running after 8 s is not waited for: the page shows "Loading TCMS data" with a retry; the build finishes in the background and the next view finds it cached.
- **Refresh from TCMS** button: needs `quality.view_evidence`, honoured at most once a minute (verified live).
- The TCMS section is its **own endpoint** (`GET /api/performance/quality/coverage/tcms`) with its own loading and error state, so a slow or absent TCMS can never delay or break the Jira figures.
- States built and rendered: loading, ok, stale, partial (unreadable runs, unreadable links, run list missing), unknown (nothing matchable), restricted, warming, unavailable (disabled, misconfigured, unauthorized, timeout, unreachable), HTTP error with retry.

## Testing

| Check | Result |
|---|---|
| `tsc --noEmit` | pass |
| ESLint | 0 errors (8 pre-existing warnings, none in changed files) |
| Full unit suite `vitest run` | 6,111 passed, 24 skipped (was 5,332 in the touched areas before; +~110 new tests) |
| DB-backed quality tests (throwaway DB on the local scratch cluster, migrated, then dropped) | 90 passed |
| `next build` (CI placeholder env, from a copy so the dev server was not disturbed) | pass; new route in the route table |
| Authorization matrix | both new calls added; 403/404/role matrix passes |
| Client import boundary, API contract catalog | pass (route documented in the catalog) |
| Real-data check | local build + prod snapshot DB + live read-only TCMS, desktop 1280 and mobile 390: no horizontal scroll, no console errors, drilldown 25 rows, every state rendered |
| Mutation check | broke latest-result, project reach, deprecated and ordering rules in turn: tests failed each time (1, 7, 5, 3 failures), restored |

New tests cover: key reading, latest-result selection (order independence, untested not hiding results, ties, deleted/aborted runs), duplicate executions, missing mappings, partition adds up, cross-project exact match, outage/timeout/unauthorized/warming/stale, the call count (pending and aborted runs never opened), no titles or comments in the cache, refresh floor, and viewer scoping.

Not run: the dependency audit gate (no dependency changed; it was already red for an unrelated advisory), and CI itself (GitHub Actions jobs do not start, see billing note); everything was replayed locally.

## Skeptical review: findings

| Concern | Outcome |
|---|---|
| Wrong denominators / false coverage | Denominator limited to TCMS-covered projects; others shown as not measured. Execution coverage of 0.3% is a real finding, not a bug |
| Leak of TCMS-wide information | **Fixed**: project list and the "only covers X" message exposed all TCMS projects; now limited to the viewer's visible projects; test added |
| Stale or misleading results | Age and source always shown; stale banner; partial flags make figures "Incomplete" |
| N+1 calls | Bounded (capped runs, cached, coalesced); pending/aborted runs never fetched |
| Latest result wrong | Verified by tests and a mutation; an untested later run no longer hides a pass |
| Duplicate counting | A case counts once per requirement and once across runs |
| Silent zeros | Every unavailable path is Unknown/stated, tested for absence of figures |
| Breaking existing Coverage | Existing sections and figures unchanged (test asserts all remain and order); only additions: one section, one drilldown kind |

Known limitations: `isDeprecated` matches any label token containing "deprecated" (a label like `not-deprecated` would be treated as deprecated); keys of moved/renamed Jira issues do not match (`CSE-3726` is not in the snapshot); runs older than the newest 100 are not read (flagged when it happens); execution links are sparse in the source data.

## Unresolved risks and decisions for you

1. **Is "typed Jira key on the TCMS test case" an acceptable requirement link?** It is explicit but human-entered and free text. If you would rather have a dedicated TCMS field or a mapping table, the pure model takes one change point (`readIssueKeys`).
2. **Projects TCMS speaks for** is derived from the keys present. A project TCMS only just started using would read as "not measured" until a case names it.
3. ~~Deprecated = label~~ Resolved in review: the label is not a supported convention, so it is no longer an exclusion.
4. **Redis**: production has no Upstash configured, so the cache is per process. Provisioning Redis (or adding a Redis container to compose) is an operations decision; no code change is needed once the env vars exist.
5. **TCMS token**: this feature needs `TCMS_KEY` in the running `web` container (or saved in Settings, encrypted). The token is still an overprivileged personal token (see `docs/ops/tcms-api.md`); nothing here changes that, and I did **not** inject it into any container. Deploying this feature live means making that decision.
6. **Low execution linkage** (2 of 619) is a data-practice finding for QA: results are mostly recorded on cases without a Jira key.
7. Importer allowlist test extended (see Authorization).

## Files

New: `src/lib/quality/testcoverage/tcmsEvidence.ts` (pure model), `src/lib/integrations/tcms/evidence.ts` (cached loader), `connection.ts` (shared client), `src/app/api/performance/quality/coverage/tcms/route.ts`, `src/components/performance/quality/coverage/TcmsSection.tsx`, and tests. Changed: drilldown route (new kind), `CoverageView.tsx` (section, drilldown kind, definitions), `regression.ts` (uses the shared client), `types.ts` (run detail fields), `engine.ts` (kind list), API catalog, importer allowlist test.

## Screenshots

![Desktop](tcms-coverage-integration-review-assets/desktop-tcms-section.png)
![Mobile](tcms-coverage-integration-review-assets/mobile-tcms-section.png)
![Drilldown](tcms-coverage-integration-review-assets/desktop-tcms-drilldown.png)
![Stale](tcms-coverage-integration-review-assets/desktop-state-stale.png)
![Unavailable](tcms-coverage-integration-review-assets/desktop-state-unavailable.png)

Element screenshots show the sticky header across the capture; that is a capture artifact, not a layout fault. Figures above come from the 2026-11-19 production snapshot and live TCMS on 2026-11-23, local only.
