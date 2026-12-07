# Phase 3: Sprint and Release Analytics (local build, not released)

Status: implemented on `feat/sprint-events-3b` (draft PR). Nothing here is pushed, merged, deployed, migrated in production or activated.
Phase 3A (metadata foundation) is already deployed (`cba98d7`); the capture flag `jira.capture_sprint_metadata` is **ON** in production
(turned on by an admin request, audit row 1723, before this work; the earlier plan assumed OFF).

## What was built, in dependency order

| Slice | What it is |
|---|---|
| 3B core | Pure sprint-history rules: events, intervals, scope classification, delivered policy |
| 3B-1 | Migration `20261116000000`: `jira_issue_sprint_events`, `jira_issue_field_events`, `jira_issue_history_coverage` |
| 3B-2 | Bounded changelog ingestion, idempotent persistence, coverage reporting |
| 3B-3 | Migration `20261117000000` (`jira_history_backfill_runs`), manual resumable backfill, admin API |
| 3C | Sprint metrics engine, visibility-scoped loader and API, dashboard, nav |
| 3D-1 | Migration `20261118000000` (`jira_version_report_links`), advisory readiness model |
| 3D-2 | Release loader and API, fail-closed QA access, admin-only version-to-report links |
| 3D-3 | Release dashboard, nav |

## Rules the code enforces
- **Event time vs observation time.** `event_at` is Jira's own history timestamp; `captured_at` is when this app stored it. Never mixed.
- **Inference is labelled.** A sprint an issue is in with no event is treated as joined at issue creation, only when that issue's history is
  complete, and every figure that depends on it is marked *Inferred*. With incomplete history it is *unknown membership*, not guessed.
- **Evidence levels** on every KPI: Observed, Reconstructed, Inferred, Incomplete, Unavailable. Burndown is not drawn unless every member
  issue's full history was read.
- **Delivered** = status category Done AND a resolution outside the cancel family, judged at the sprint boundary from the issue's own
  history, never from today's status. Cancelled work leaves the denominator. Done with no resolution is *ambiguous*: counted, not delivered.
  Unmapped statuses are surfaced, not guessed. Story points use the story-points field only; the estimate field is never mixed in.
- **Authorization is in SQL.** Issue data reaches the metrics only through the viewer's assignee scope. Filters can only narrow it. A sprint
  or release with no visible issue is a 404, the same as one that does not exist.
- **Release readiness is advisory** and fail-closed: Blocked > At risk > Unknown > Ready; missing evidence is Unknown. It never authorizes a
  deployment, and QA sign-off is never inferred from issues being Done nor release approval from QA sign-off.

## Migration plan (production, needs approval)
Three additive migrations, applied in order by `docker/deploy.sh` after its destructive-SQL guard (verified: no hits on any of them):
`20261116000000_jira_history_events`, `20261117000000_jira_history_backfill_runs`, `20261118000000_jira_version_report_links`.
Verified locally: apply from empty, schema drift = 0, replay on a fresh database, real-DB suite 19 files / 318 tests.
**Recovery**: the tables are new and independent; nothing in the application reads them until a feature is used. If a problem appears, the
safe response is to stop using the feature (no data is lost and nothing needs removing). Dropping the tables is a deliberate, separate,
operator-approved step and is never part of a migration or a deploy. Historical records are never deleted implicitly.

## Activation sequence (each step needs separate approval)
1. Merge and deploy the code (migrations apply; no feature runs; the new pages show empty states).
2. Confirm Phase 3A: after a scheduled sync, `metadata` summary present, `pagesFailed = 0`, sprint and version tables populated.
3. Admin runs a **dry run** of the backfill for one project (one count request; writes only the run row), reads the estimate.
4. Admin starts a **bounded** backfill (default 500 requests / 10 minutes), reviews the run summary, then resumes in further bounded stretches.
5. Admin links versions to Test Completion Reports (Release analytics, bottom of the page).
6. Review the pages with the data; decide on wider rollout.
`ALLOW_WEB_MIGRATE=true` is required for any backfill POST (existing ops switch); leave it off otherwise.

## Backfill plan
Manual only; never started by deploy, migration, schedule or sync. Scope must be explicit (`sprintIds` or `projectKeys`, optional
`updatedSince`). One run at a time (database-enforced). Budgets per stretch: requests (default 500, max 5000) and time (default 600 s, max
3600 s); reaching either **pauses** the run, resumable. Pause and stop are checked before every issue. A checkpoint (search page token) is
written only after a page is fully stored; a crash re-reads at most one page, and issues whose history is already complete are skipped.
Request cost: one search request per 50 issues plus at least one changelog request per issue (long histories need more). Jira rate-limit
responses are retried with backoff by the shared client.
**Honest limit:** Jira cannot search "was in sprint". An issue that left a sprint and is outside the project window of the scope is not found;
the sprint's figures say so through their evidence level rather than hiding it. Using `projectKeys` with `updatedSince` finds them.

## Rollback
- Capture: set `jira.capture_sprint_metadata` to false (Settings, or direct settings write by the operator). No deploy or restart.
- Backfill: press stop (or pause). Stored events remain and are idempotent on any later run.
- Pages: hide "Sprints" and "Releases" in Settings > Features. Code and data stay.
- Application: `docker tag performance-web:previous performance-web:local && docker compose ... up -d --force-recreate --no-deps web cron`.

## Monitoring
Data Health (freshness and quality), the Jira sync audit row `metadata` block, backfill run counters (`GET /api/performance/history-backfill`),
`[jira-metadata]` and `[history-backfill]` log lines, and `jira_issue_history_coverage` status counts (complete / partial / unavailable).
Stop conditions: sync duration well above the 4 to 11 s baseline, any sync failure attributable to metadata, `storeErrors > 0` in a run, or
repeated `request_budget` pauses without progress.

## Exact approval gates (none granted)
Push and open PRs; merge; deploy and apply the three migrations; run any backfill (dry run included, since it calls Jira); change any production
setting; enable `ALLOW_WEB_MIGRATE`; link versions to reports in production; any change to existing authorization (F-1, F-2, F-3 stay separate).

## Review findings fixed before the PR
- Backfill could be resumed a second time while a slow page was still running (heartbeat was per page). The heartbeat is now refreshed before
  every issue; the test fails at 600 s on the old behaviour.
- A missing issue creation date was silently replaced by the sprint start. It is never substituted now: membership is unknown instead.
- The creation-time inference is assessed per issue: strong when created during the sprint, weak when it predates the sprint start (counted
  and explained in the evidence note). Every KPI card now explains a non-reconstructed evidence badge.
- Release dates: Jira's version date is shown only as the Jira version release date. A planned date is shown only while the version is
  unreleased. The actual deployment date comes only from a linked Test Completion Report (unrestricted viewers) and is otherwise
  Unavailable or Restricted; marking a version released in Jira never creates one.

## Known limitations
- Release scope changes are only what this app observed since capture began (first/left seen); Jira's fixVersion history is not captured.
- Jira does not record deployments, so the actual deployment date exists only when a linked Test Completion Report records the go-live date.
- Story-point burndown uses the story-points field; teams using only the estimate field show unestimated issues.
- The browser checks were run with a throwaway headless-Chromium harness against the real components with mocked network; there is no
  Playwright dependency in the repository, and none was added.
