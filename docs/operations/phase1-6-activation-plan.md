# Phase 1–6 operational activation plan

Status: **plan only; the baseline below was collected read-only on 2026-11-06 (~23:30 WIB). No production write was made.**
Authenticated UI verification: **NOT RUN** (no approved browser session).

## 0. How production was reached (approved path, no new mechanism)

Production is the Mac mini "Elime's Mac mini" (`Elimes-Mac-mini.local`), Colima, compose project `performance` (see `docs/ops/runbook.md`). The established read pattern is the one `docker/health-check.sh` already uses: `docker exec performance-db-1 psql -U performance -d performance`. Every query ran with `PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=8000'`. No env file was opened; no secret was read. The legacy Supabase database was not used.

Target verification:

| Check | Result |
|---|---|
| Host | Elime's Mac mini; Docker context `colima` |
| Containers | `performance-db-1` (postgres:17-trixie, healthy, up 5 d), `performance-web-1` (healthy, started 2026-11-06 15:11Z), `performance-cron-1`, `performance-tailscale-1` |
| Database | `performance`, PostgreSQL 17.11, `pg_is_in_recovery()` = false, session `transaction_read_only` = on, `statement_timeout` = 5–8 s |
| Schema version | 45 migrations applied, none unfinished; latest `20261210000000_quality_foundation`, which is the latest migration in `d8d2dd1` |
| Application version | **Inferred, not proven.** Image `performance-web:local` has no SHA label. It was built 22:11 WIB, five minutes after `d8d2dd1` was committed (22:06 WIB), and the schema matches. |
| Logs | `performance-web-1`, last 2 h: 0 lines matching `error` or `auth:infra`. Cron container: last runs return 200 (`jira not due (wrong_hour)`, `scm not due yet`). |

Remaining access blocker: **authenticated browser session** (see §J).

## A. Production baseline (verified)

| Component | Configured | Enabled | Records | Last run | Status |
|---|---|---|---|---|---|
| Jira | yes; auto-sync daily at 08:00 WIB, weekdays | `performance.auto_sync_enabled` = true | 32,848 active issues, 36 projects | last success 2026-11-06 01:00Z; 80 success / 5 failed (last failure 2026-10-26, "orphaned: exceeded max run duration") | operational |
| GitHub | yes; `auth_mode` = oauth, token present (validity untested) | `github.enabled` = true; `scm.auto_sync_frequency` = weekly | 116 repositories, 0 archived | last success 2026-11-04 01:44Z; 22 success / 5 failed (last failure 2026-10-28) | repository list syncs; nothing downstream |
| GitLab | n/a | n/a | none can exist | n/a | unsupported (stub) |
| Jenkins | n/a | n/a | none can exist | n/a | unsupported (stub) |
| Phase 2 Alerts | `alerts.config` saved | master switch **ON**; all 8 rules enabled (3 of them default off in code) | no table by design | on-demand only; no history | can evaluate when a manager or admin opens the page |
| Phase 3 History | capture flag ON | `jira.capture_sprint_metadata` = true | 46 sprints (3 active, 42 closed, 1 future), 786 sprint links, 56 versions, 49 version links; **0** sprint events, **0** field events, **0** history-coverage rows, **0** backfill runs | sprint and version metadata last seen 2026-11-06 01:00Z | metadata current; history absent |
| Phase 4 Capacity | 1 membership (Finance), 1 schedule, 0 holidays, 0 adjustments | `planning.capacity_enabled`, `forecast_enabled`, `risks_enabled` = true | 0 snapshots, 422 leave days | n/a (manual) | nearly empty |
| Phase 4 Risks | `risks.config` saved | 1 of 9 rules enabled (`aging_blocked_work`); 8 off | 0 risk records, 0 events | never evaluated | no evaluation has run |
| Phase 5 Delivery | `delivery.environments.config` = `{production:[],nonProduction:[]}` | `delivery.metrics_enabled`, `reliability_enabled`, `ingestion_enabled` = true | 116 repos; **0** repo→squad mappings, **0** PRs, commits, pipelines, deployments, incidents | 0 runs | not ingested |
| Phase 6 Quality | **0** source mappings | `quality.metrics_enabled`, `release_enabled`, `ingestion_enabled` = true | all 8 quality tables **0** rows | 0 runs | not configured, not ingested |

Phase 5 and Phase 6 risk-rule configs were not found in `settings`, so their rules are at the code default (off).

Other verified facts:
- **Accounts (aggregate):** admin 2 (0 must change password), manager 8 (1), user 10 (1). Which manager is the test account was not determined.
- **Jira project IDs:** 36 of 36 projects have `jira_project_id` NULL.
- **Org classification (settings):** defect `["Defect","Defect Sub-task","Defect Task"]`, bug `["Bug"]`, containers `["Epic","Release Tracker","Test Plan","Test Set","Idea"]`, tests `["Test Execution","Sub Test Execution","Test"]`. No `jira_classification.*` rows, so code defaults apply; no project policies stored.
- **Unclassified issue types (in no org list, and not a default work item):** Improvement 16, Submit a request or incident 46, Ask a question 1, On-Call 8, Precondition 3, Incident 1. These stay Unknown.
- **Jira link types seen:** `Test` 998, `Defect` 822, `Problem/Incident` 101 (plus others). Severities: Critical, Major, Moderate, Minor, Low.
- **Roster:** 52 members in 7 squads (`squad_roster_members`). `jira_users` has 160 people, only 5 with a raw squad; the roster profile is overlaid at read time.

## B. Operational readiness matrix

| Phase | Deployed | Configured | Data available | Ingestion | UI verified | Status |
|---|---|---|---|---|---|---|
| 1 Data Health | yes | Jira + GitHub scheduled | Jira healthy; GitHub weekly | n/a | NOT RUN | PENDING (GitLab/Jenkins absent from the page) |
| 2 KPI Alerts | yes | on, 8 rules | computed live | on demand | NOT RUN | PENDING |
| 3 Sprints/Releases | yes | capture on | current metadata only | history backfill never run | NOT RUN | PENDING |
| 4 Capacity | yes | flags on; inputs almost empty | 1 membership, 1 schedule, 422 leave days | none exists | NOT RUN | PENDING |
| 5 Delivery | yes | flags on; no mappings or env names | none | never run | NOT RUN | PENDING |
| 6 Quality | yes | flags on; no mappings | none (evidence tables) | never run | NOT RUN | PENDING |

## C. Data reconciliation

**Defects (Phase 6 vs Defect Bug Tracker).** 2,819 active defects by org type (Defect Task 1,742; Defect Sub-task 646; Bug 384; Defect 47). Both screens read these rows. Scoped breakdown, aggregated:

| Bucket | Count |
|---|---|
| Unassigned | 180 |
| Assigned to a person not in the squad roster | 742 |
| Assigned to a roster member | 1,897 |
| of which by roster squad: CSE 818, Upstream 590, Downstream 276, Finance 178, Growpay 33, EM 2 | |
| Created this calendar year / unresolved | 987 / 462 |

Phase 6 limits a restricted viewer to defects assigned to that viewer's visible people, so at least 922 defects (unassigned plus non-roster assignees) can never appear for any restricted viewer, and a viewer scoped to a single squad sees at most that squad's share. This confirms scope as the mechanism behind a restricted zero. **Not run:** the specific viewer's effective visibility through the application's resolver, so the screenshot viewer's exact number is unverified. PR #154 only changes the labels.

**Empty `quality_*` tables do not mean no defects.** Defect volume/open/critical read live `jira_issues`.

**Phase 3.** Current sprint and release membership is observed; every history-dependent metric needs events that do not exist yet (0 rows).

**GitHub vs Jira.** Not reconcilable: no PR has been ingested.

## D. Dashboard inventory (cause confirmed against production counts; UI state NOT_VERIFIED)

| Route | Widget | Cause | Class | Remediation | Approval |
|---|---|---|---|---|---|
| /settings/data-health | source cards | GitLab/Jenkins/phase 3–6 runs not listed | code gap | none yet | code change |
| /performance/alerts | rows | on; evaluates when opened; change rules need two periods (window ends 90 days ago) | POPULATED or insufficient (NOT_VERIFIED) | none | no |
| /performance/sprints | committed/added/removed/carry-over, burndown, predictability | 0 sprint events, 0 coverage | HISTORY_MISSING | Phase 3 backfill | yes |
| /performance/sprints | velocity trend | not built | UNAVAILABLE | none | n/a |
| /performance/releases | versions, scope | 56 versions captured | NOT_VERIFIED | none | no |
| /performance/releases | readiness | no linked report; restricted = Unknown | RESTRICTED / NOT_INGESTED | link reports | yes |
| /performance/releases | trend chart | not built | UNAVAILABLE | none | n/a |
| /performance/capacity | totals, heatmap | 1 membership, 1 schedule, 0 holidays | NOT_CONFIGURED | enter data | yes |
| /performance/workload, forecast | distribution, forecast | forecast needs 3 past sprints with history and known capacity | HISTORY_MISSING | backfill + capacity | yes |
| /performance/risks | list | 1 rule on, never evaluated, 0 records | NOT_INGESTED (not evaluated) | manual evaluate | yes |
| /performance/delivery/* | PR, CI, deployment | 0 mappings, 0 rows, no runs | NOT_CONFIGURED / NOT_INGESTED | Batch 3 | yes |
| /performance/delivery/dora | deploy frequency, lead time | `delivery.environments.config` empty | NOT_CONFIGURED | set env names | yes |
| /performance/delivery/dora | change failure, recovery, rework | no incident adapter; rework unavailable by design | UNAVAILABLE | none | n/a |
| /performance/quality/* | coverage | 0 mappings, 0 evidence | NOT_CONFIGURED | Batch 2 | yes |
| /performance/quality/defects | counts | scope-limited for restricted viewers; PR #154 labels | RESTRICTED / OBSERVED_ZERO (scoped) | none | no |
| /performance/quality/defects | escapes | 0 classifications | NOT_INGESTED (not classified) | people classify | yes |
| /performance/quality/coverage | automation, per-test results | no source | UNAVAILABLE | none | n/a |

## E. Missing configuration (exact; verified against production)

Already satisfied: all 12 feature switches, `jira.capture_sprint_metadata`, Jira and GitHub credentials, Jira auto-sync, alerts master switch, `ALLOW_WEB_MIGRATE=true` on `web`.

Missing:
1. **Quality Sources mappings** (0 rows). Original proposal; the verified, final proposal is in §K (four to activate, two held):

| Kind | Value | Production evidence | Risk of false inclusion |
|---|---|---|---|
| requirement_type | Story | 2,533 Story | Task stays out (18,675 rows) |
| test_type | Test | 1,443 Test | low |
| test_execution_type | Test Execution | 2,963 | Sub Test Execution (206) left unmapped: role unresolved |
| release_tracker_type | Release Tracker | 568; is an org container | low |
| link_tests | `Test` (the link-type name) | 998 links | needs one endpoint to be a test type; others skipped and counted |
| severity_critical | Critical | present in `jira_severities` | none |

`defect_type` is not saved: it comes from the org settings. Optional: `link_defect_found` = `Defect` (822), `link_incident` = `Problem/Incident` (101); both need a review of what they connect before saving.

2. **Repository→squad mappings** (0 of 116) and **production environment names** (`delivery.environments.config` empty).
3. **Capacity data:** schedules, memberships (1 squad of 7), holidays.
4. **Defect classifications** (0) for production-escape metrics.
5. **Roster coverage:** 742 defects are assigned to people outside the roster.

## F. Activation dependency graph (re-validated; satisfied items marked ✔)

```
✔ switches, ✔ Jira sync, ✔ sprint/version metadata
   → history backfill [API ready: admin + ALLOW_WEB_MIGRATE ✔; never run]
      → sprint analytics, burndown, predictability → Forecast (also needs capacity data)
✔ GitHub creds, ✔ repositories (116) → repo→squad mappings ✗ → delivery ingest ✗
   + environment names ✗ → deployments → deploy frequency, lead time
   (change failure/recovery: blocked, no incident adapter)
✔ org classification → Quality Sources mappings ✗ → evidence_refs ingest ✗ → coverage
   → person classifications ✗ → escapes; history backfill → reopen rate
capacity inputs (partial) → capacity view → snapshots (manual) → forecast
```

No circular dependencies. Blocked with no code path: GitLab, Jenkins, incidents, automation, per-test results, rework.

## G. Activation batches (none approved)

A dry run still writes a run row; treat it as a write.

**Batch 1 — access.** Normal password change by the two accounts flagged `must_change_password` (the owners; not a bypass). Authenticated UI check per role. Writes: none by us.

**Batch 2 — Quality Sources mappings (PARTIAL GO; see §K).** Save **four** mappings as an admin (not six; two are valid but inert): `requirement_type=Story`, `test_execution_type=Test Execution`, `link_tests=Test`, `severity_critical=Critical`. Procedure, verification and rollback are in §K.5.

**Batch 3 — bounded ingestion.**
- Quality: `POST /api/performance/quality/ingest {"dataset":"evidence_refs","mode":"dry_run","rowBudget":20000}`, review counters, then `mode:"execute"`. Writes: `quality_evidence_refs`, `quality_release_links`, run and coverage rows.
- Delivery (after repo mapping and env names): one repository, ≤30-day window, `requestBudget` 200, `dry_run` first.
- Stop on budget reached or failed status. Rollback for derived rows: confirm the delete path before approving.

**Batch 4 — Phase 3 history backfill (separate approval).** `POST /api/performance/history-backfill {"action":"dry_run","scope":{"sprintIds":[<2–3 recent ids>]},"requestBudget":100,"timeBudgetSec":300}` then `start`; widen by `projectKeys` + `updatedSince` only after review. Defaults ≤500 requests / 600 s, one active run; `stop` available. Writes: `jira_issue_sprint_events`, `jira_issue_field_events`, `jira_issue_history_coverage`, run row. Known gap: an issue removed from a sprint and in no in-scope project cannot be found. Existing sprint metrics will change when history arrives; announce first.

**Batch 5 — evaluations.** Phase 4 risk evaluation (1 rule on), Phase 5/6 rules (all off): review before enabling anything. Alerts are already on.

**Batch 6 — sign-off.** Authenticated, per-role verification.

## H. Operational risks

- **Security:** the Defect Bug Tracker is org-wide for every `access_performance` user. Phase 6 does not copy that; do not widen it.
- **GitHub depends on one person's OAuth token** (runbook §4b). Weekly sync; a departure silently stops it. Prefer a service-account PAT.
- **Data integrity:** a wrong `link_tests` mapping creates wrong evidence refs; no ingest infers pass/fail or escapes.
- **Scheduler:** only Jira/SCM/Confluence/digest syncs are scheduled. Data Health says nothing about phases 3–6.
- **Historical KPIs:** the backfill changes sprint metrics; announce first. It does not rewrite stored snapshots.
- **Failed Jira runs** are historical (last 2026-10-26); none since.
- **Alerts config differs from code defaults** (3 rules enabled that default off): confirm it was intentional.

## I. Immediate execution plan (max five)

1. Owners of the two flagged accounts complete the normal password change, then an authenticated UI check (Batch 1).
2. Approve **Batch 2** (six mappings).
3. After Batch 2, approve the Quality `evidence_refs` dry run, then execute.
4. Approve repo→squad mappings for a pilot squad plus environment names, then one-repo GitHub dry run.
5. Approve the 2–3 sprint Phase 3 backfill dry run.

## J. Decisions

| Area | Decision | Reason |
|---|---|---|
| Production health | **GO** | host, DB and web healthy; migrations current; Jira synced today; 0 errors in recent logs. Release identity is inferred from build time and schema, not a SHA label. |
| Data source readiness | **PENDING** | Jira operational; GitHub repos synced but nothing ingested; GitLab/Jenkins unsupported |
| Mapping readiness | **PARTIAL GO** | four mappings verified and effective; `test_type` and `release_tracker_type` valid but inert; Sub Test Execution stays unmapped (§K) |
| Phase 3 backfill readiness | **PENDING** | API unlocked and bounded; needs explicit approval |
| Phase 4 activation readiness | **PENDING** | capacity inputs almost empty |
| Phase 5 ingestion readiness | **PENDING** | no repo mappings or environment names |
| Phase 6 ingestion readiness | **PENDING** | blocked on Batch 2 |
| Phase 1–6 operational sign-off | **NO-GO** | no authenticated UI evidence; most phases not yet ingested |

## K. Batch 2 preflight (read-only; collected 2026-11-07 ~00:00 WIB)

Status of related PRs: #154 (restricted-view labels) is **open, draft, not merged**; #155 is this draft. Production still has **0 rows** in `quality_source_mappings`.

### K.1 The mapping contract (from the code)

- Mappings are **global** (columns: `id, kind, value, created_by_user_id, created_at`; unique `(kind, value)`). They are not project-specific. Project-specific behaviour exists only for the Task-eligibility policy, which this batch does not touch.
- Every value is a **name string**, matched case-insensitively and trimmed (1 to 120 characters, no control characters). Nothing is an ID or key.
- `link_tests` matches the **Jira link-type name** stored in `jira_issue_links.link_type`. It is not the "tests"/"is tested by" description labels, and not an issue type. It is **not validated against Jira**: a typo or a label such as `tests` is accepted and silently matches nothing (tested).
- Conflicts are refused with HTTP 409 for: `requirement_type` that is an org container, test or defect type; `test_type`/`test_execution_type` not in the org test list; `release_tracker_type` not in the org container list; a defect type (comes from org settings); a duplicate.
- Saving a mapping writes one row and one audit row in a single transaction. It does **not** trigger ingestion, recalculation or risk evaluation.

### K.2 Verification of each mapping

| Mapping | Verified value | Production evidence | Eligible records | Conflict with org settings | Decision |
|---|---|---|---|---|---|
| requirement_type | `Story` | 2,533 Story issues (2,031 done, 397 new, 104 indeterminate, 1 unmapped) | 2,533 before cancellation and visibility exclusions | none (not a container, test or defect type) | **GO** |
| test_execution_type | `Test Execution` | 2,963 issues; 432 are on a `Test` link | 432 linked executions | none (in org test list) | **GO** |
| link_tests | `Test` (link-type name; labels "tests" / "is tested by", 998 rows, one case spelling) | see K.3 | 869 link rows yield evidence | n/a (not validated) | **GO** |
| severity_critical | `Critical` | severity field `jira_severities`: Critical 192, Major 716, Moderate 1,201, Minor 573, Low 132, none 5. Priority is a separate field (Highest, High, Medium, Low, Lowest) and has no Critical. The loader reads `severity_id`. | 192 defects | n/a | **GO** |
| test_type | `Test` | 1,443 Test issues, but **0 links of any type touch a Test issue**, and 1,442 have no parent | 0 | none | **HOLD: valid, inert** |
| release_tracker_type | `Release Tracker` | 568 issues | no live metric reads this kind (only the classification preview) | none | **HOLD: valid, inert** |

Sub Test Execution (206 issues): no link of any type touches it, so it has no evidence to classify. Leave **unmapped**.

### K.3 Link evidence (`link_tests = Test`)

All 998 `Test` links, by endpoint pair (a link is direction-agnostic in the code; both directions are read the same way):

| Outcome | Link rows | Detail |
|---|---|---|
| **Evidence ref (execution)** | **869** | Test Execution with Task 391 (381 + 10), Defect Task 323 (285 + 38), **Story 84 (82 + 2)**, Release Tracker 63, Bug 7, Epic 1 |
| Skipped: neither endpoint is a test type | 127 | Task/Task 33, Task/Story 71 + 10, Task/Defect Task 3 + 2, Task/Bug 3 + 1, Story/Story 1, Defect Task/Defect Task 1, Task/Release Tracker 2 |
| Skipped: both endpoints are test types | 2 | Test Execution/Test Execution |
| Missing endpoint | 0 | |

- **Direction:** the 869 include both orientations (Test Execution as `from` and as `to`). The code handles both. Production labels are consistently "tests" / "is tested by".
- **Requirement relevance:** with `requirement_type = Story`, only the 84 Story-linked rows (**71 distinct Stories**, 2.8% of Stories) can count toward requirement coverage. The other links attach executions to Tasks and Defect Tasks, which are not requirements. The Task policy is **not** activated.
- **Ambiguity:** none found for direction or link type. The 127 non-test links under the same link type are skipped and counted, not guessed.
- **Executions' state:** of the 432 linked executions, 428 are Done and 4 are not. The ingest derives *executed* only when a resolution name is known from the changelog, and production has **0 changelog events**. So all 428 become **Unknown**, the 4 become *planned*, and **none is *executed*** until history exists for them. Done is never promoted to executed or passed.

### K.4 KPI impact

| Metric | Today | After the four mappings (no ingestion yet) | After `evidence_refs` ingestion | Notes |
|---|---|---|---|---|
| Eligible requirements | Unavailable (no requirement type) | ≈ 2,533 Stories (less cancelled, scope-limited for restricted viewers) | same | new denominator; no existing KPI uses it |
| Requirement design coverage | Unavailable | Unknown (no materialised evidence) | **0%, observed from complete evidence**: no Test-type issue is linked | **false-negative risk:** 1,443 Test issues exist but are tied to requirements by parent/Test Plan, not by link. Treat as not meaningful until that is decided. |
| Requirement execution coverage | Unavailable | Unknown | 71 Stories linked; *executed* = 0 and 428 executions Unknown | moves only after history backfill reaches the executions |
| Test execution coverage (reports) | Unavailable | unchanged | unchanged | comes from Test Completion Reports; restricted viewers see Restricted |
| Regression pass rate | Unavailable | unchanged | unchanged | no pass/fail source exists |
| Critical open defects | Unknown (no severity mapped) | **0 (observed)**: all 192 Critical defects are in a Done status category (12 of them have no resolution date) | same | a real zero, scoped for restricted viewers (PR #154 labels it) |
| Defect density per release | Unavailable | available where a release has delivered Stories | same | requirement mapping supplies the denominator |
| Release quality | off/unknown | `severity_critical` feeds critical-unresolved | needs linked report | rules stay off |
| Classification completeness | Unknown | unchanged | unchanged | needs people to classify |

**Existing KPIs:** none of the six kinds is read by delivery, capacity, workload, sprint or release analytics (checked by search). No live denominator changes; Quality figures only move from Unavailable/Unknown to computed. Stop condition not triggered.

### K.5 Activation procedure (not executed)

Preconditions: an **administrator** signed in normally (the `quality.configure` capability is admin-only; managers, including restricted managers, lack it); `quality.metrics_enabled` is ON (verified).
Operation (Quality Sources page, or `POST /api/performance/quality/sources/mappings` body `{"kind":"<kind>","value":"<value>"}`), four times:

1. `requirement_type` / `Story`
2. `test_execution_type` / `Test Execution`
3. `link_tests` / `Test`  (type the link-type name exactly; not "tests")
4. `severity_critical` / `Critical`

Expected writes: **4 rows** in `quality_source_mappings` and **4 audit rows** (`quality.mapping.created`, category `quality`, resource `quality_source_mapping`). No other table changes; no ingestion, recalculation or risk evaluation is triggered.

Verification (read-only):
```sql
select kind, value from quality_source_mappings order by 1;                      -- expect exactly the 4 rows
select action, details from audit_logs where action like 'quality.mapping.%' and created_at > now() - interval '1 hour' order by id;   -- expect 4 created, 0 deleted
select count(*) from quality_evidence_refs;                                        -- expect still 0
select count(*) from quality_sync_runs;                                            -- expect still 0
```
Then one authenticated look at Quality Overview (admin): requirement tiles move from "not mapped" to Unknown, Critical open defects shows 0, and the mapping-conflicts panel is empty.

Rollback: delete each mapping from the same page (`DELETE` with the same body); each delete writes a `quality.mapping.deleted` audit row. Evidence already materialised is kept, but nothing has been materialised yet.
Stop conditions: a 409 conflict message; any row count other than 4; any evidence or run row appearing.

### K.6 Validation

Run on 2026-11-07, `vitest`, focused: 129 tests in 7 files, **all passed** (existing mapping, foundation, source-route, ingest, coverage and defect-engine tests, plus a temporary production-preflight test, not committed). The preflight covered: the six values validate and do not conflict with the production org settings; Task/Epic/Test/Bug as requirement refused or allowed per rule; a `tests` label or typo accepted but matching nothing; each production endpoint pair (both directions) producing the expected evidence or skip reason; Done without a changelog resolution staying Unknown; a Planned execution staying planned; case-insensitive link matching. Restricted-manager write denial relies on the existing route-gating test and the capability table (admin-only `quality.configure`); it was not re-run against a live session (authenticated checks NOT RUN).

### K.7 Next dependency (separate approval)

After the mappings, the next write is the Quality `evidence_refs` ingestion (dry run first; a dry run writes a run row). Expected counters on execute: about 869 refs, 129 skipped (127 not-test, 2 both-test). Making any execution *executed* needs the Phase 3 history backfill, whose scope can only be by project or sprint: the nine projects holding the linked executions (OD 155, GROWPAY 83, OPUS 71, CSE 67, OPK 34, FIN 16, AL 4, MM 1, AO 1) contain **21,348 issues**, so a single-issue-type backfill is not possible and the request budget must be sized for that.

## L. Execution record (2026-11-07, production, explicitly approved)

| Step | What ran | Result |
|---|---|---|
| Batch 2A | 4 Quality Sources mappings saved through the admin API (`requirement_type=Story`, `test_execution_type=Test Execution`, `link_tests=Test`, `severity_critical=Critical`) | 4 rows, 4 `quality.mapping.created` audit events. `test_type` and `release_tracker_type` not saved. |
| Batch 3A | Quality `evidence_refs` dry run (run 1) | 1,014 examined, 869 predicted, 127 not-test + 2 both-test skipped; wrote one run row and one audit row only |
| Batch 3B | `evidence_refs` execute (run 2) | 867 refs (two duplicate pairs collapsed), 16 release links, 0 errors, 4 coverage scopes complete |
| Phase 3 backfill | dry run, then all 46 sprints | 3,931 issues read, all complete, 0 partial/unavailable/errors |
| Phase 3 backfill | 9 execution projects (AL, AO, CSE, FIN, GROWPAY, MM, OD, OPK, OPUS), 5,000-request chunks | 27,904 issues read + 4,120 already complete, 0 partial/unavailable/store errors |
| History totals | after both runs | 38,783 sprint events, 233,114 field events, 31,835 history-coverage rows |
| Quality re-ingest | `evidence_refs` re-run (runs 3, resumed to completion) to refresh states | refs unchanged at 867; release links 1,134 (the backfill added fix-version rows); execution states: **229 executed, 4 planned, 634 unknown** |
| `execution_snapshots` | run 4 | nothing to read: no Test Completion Report has progress points; `test_reports` coverage = unavailable |
| Risk rules | Quality: all 9 enabled at default thresholds (audited). Phase 4: all 9 enabled (was 1 of 9), thresholds unchanged | previews run; nothing persisted (see below) |
| Not run | Phase 5 GitHub ingestion (no repo→squad mappings or environment names exist), Phase 4 capacity snapshots, Phase 5 rules | |

"Executed" means the Jira execution activity completed with a real resolution; it never means passed. 634 executions remain Unknown (Done without a recorded resolution, or not covered by history).

Risk preview results (read-only previews; the admin account used is a **restricted viewer**, so it can preview but not persist, and it cannot see Test Completion Reports): Quality, 50 releases, 12 breached (`incomplete_defect_classification`), 50 ok (`unresolved_critical_defects`: 0 open critical), 388 unknown (reports outside visibility, evidence not materialised). Phase 4, 7 squads, with breached, approaching, ok and unknown results across the nine rules. Persisting stored risk records needs an unrestricted viewer; visibility was not widened.

Still open: the design-coverage and execution-coverage 0% false-negative risk from §K.4 and the Batch 3A report (code correction not made); defect history coverage is 2,248 of 2,819; GitHub ingestion prerequisites; authenticated UI verification of rendered pages.

## Appendix: SQL pack (validated against the production schema; read-only)

Run with `docker exec -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=8000' performance-db-1 psql -U performance -d performance -At -c "<sql>"`. Corrections made to the earlier pack: `delivery_sync_runs` and `quality_sync_runs` have no `created_at` (use `started_at`); Jira freshness uses `updated_date`; successful Jira runs have `status = 'success'`.

```sql
select count(*) issues, count(distinct project_id) projects, max(updated_date) newest from jira_issues where deleted_at is null;
select id, mode, status, started_at, finished_at from jira_sync_runs order by id desc limit 5;
select status, count(*) from jira_sync_runs group by 1;
select provider, status, count(*), max(finished_at) from scm_sync_runs group by 1,2;
select key, left(value::text,100) from settings where key ~ '^(jira\.capture|planning\.|delivery\.|quality\.|performance\.auto_sync|scm\.auto_sync|alerts\.config|risks\.config|github\.enabled|github\.auth_mode|performance\.last_sync_at|scm\.last_sync_at)' order by 1;
select r.key, r.value->>'enabled' from settings s, jsonb_each(s.value::jsonb->'rules') r where s.key in ('alerts.config','risks.config') order by 1;
select (select count(*) from jira_sprints) sprints,(select count(*) from jira_issue_sprints) sprint_links,(select count(*) from jira_versions) versions,(select count(*) from jira_issue_versions) version_links,(select count(*) from jira_issue_sprint_events) sprint_events,(select count(*) from jira_issue_field_events) field_events;
select status, count(*) from jira_issue_history_coverage group by 1;
select id, mode, status, created_at from jira_history_backfill_runs order by id desc limit 5;
select (select count(*) from scm_repositories) repos,(select count(*) from delivery_repo_mappings) mapped,(select count(*) from delivery_pull_requests) prs,(select count(*) from delivery_commits) commits,(select count(*) from delivery_pipeline_runs) pipelines,(select count(*) from delivery_deployments) deployments,(select count(*) from delivery_incidents) incidents;
select id, dataset, mode, status, started_at from delivery_sync_runs order by id desc limit 5;
select (select count(*) from quality_source_mappings) mappings,(select count(*) from quality_evidence_refs) refs,(select count(*) from quality_execution_snapshots) snaps,(select count(*) from quality_release_links) rel_links,(select count(*) from quality_defect_classifications) classified,(select count(*) from quality_metric_snapshots) metric_snaps,(select count(*) from quality_sync_runs) runs,(select count(*) from quality_source_coverage) coverage;
select id, dataset, mode, status, started_at from quality_sync_runs order by id desc limit 5;
select (select count(*) from capacity_memberships) memberships,(select count(*) from capacity_schedules) schedules,(select count(*) from capacity_holidays) holidays,(select count(*) from capacity_adjustments) adjustments,(select count(*) from capacity_snapshots) snapshots,(select count(*) from person_leave_days) leave_days,(select count(*) from risk_records) risks,(select count(*) from risk_events) risk_events;
select it.name, count(*) from jira_issues ji join jira_issue_types it on it.id=ji.issue_type_id where ji.deleted_at is null group by 1 order by 2 desc;
select link_type, count(*) from jira_issue_links group by 1 order by 2 desc limit 15;
select name from jira_severities where deleted_at is null order by 1;
select role, count(*) total, count(*) filter (where must_change_password) must_change from users group by 1;
select count(*) projects, count(*) filter (where jira_project_id is not null) with_jira_id from jira_projects;
select case when ji.assignee_id is null then 'unassigned' when r.id is null then 'assignee_not_in_roster' else 'assignee_in_roster' end bucket, count(*)
  from jira_issues ji join jira_issue_types it on it.id=ji.issue_type_id left join jira_users u on u.id=ji.assignee_id left join squad_roster_members r on r.jira_account_id=u.jira_account_id
  where ji.deleted_at is null and it.name in ('Defect','Defect Sub-task','Defect Task','Bug') group by 1 order by 1;
```
