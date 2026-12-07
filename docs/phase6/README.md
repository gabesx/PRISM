# Phase 6: Quality Engineering Intelligence

Status: implemented locally on `feat/phase6-quality-intelligence` (based on `origin/main` d0faff7, which contains Phases 3, 4 and 5; Phase 5 is merged and deployed, so no dependency branch was needed). Not pushed, merged or deployed. Every Phase 6 switch ships **OFF**; nothing runs automatically.

Sections marked *(filled at integration)* are completed from the stage reports once the stages land.

## 1. Existing capability audit (baseline d0faff7)

| Capability | State | Evidence in the repository |
|---|---|---|
| Test Completion Reports | **Implemented, manual** | `test_reports` (scope, test types and their status, effort, exit criteria, sign-offs, a per-date `progress` series of planned/run counts, defect scope, release/checklist). Typed in by a person; **no per-test data**. Zero reports exist in production today |
| Test management data (Xray-style) | **Partial, via Jira** | Jira holds `Test` (1,443) and `Test Execution` (2,963) issues, links of type `Test` ("tests", mostly Test Execution → Task/Story/Defect Task/Release Tracker), `Defect` ("created", Test Execution → Defect Task). **No per-test pass/fail results**: a Done Test Execution says the activity completed, not that tests passed |
| Per-test results, regression results, automation results | **Missing** | No table, field or integration supplies them. `test_results` is always Unavailable |
| Jira defects and severity | **Implemented** | `jira_issues` (issue types Bug, Defect Task, Defect Sub-task; severity Critical/Major/Moderate/Minor/Low; labels; parent), synced daily |
| Defect lifecycle history | **Partial** | Phase 3 `jira_issue_field_events` (status/resolution transitions) and `jira_issue_history_coverage`, but **the history backfill has never been run in production** (0 runs, 0 events), so reopen facts are Unknown until it is |
| Fix versions and releases | **Implemented** (Phase 3A) | `jira_versions`, `jira_issue_versions` (49 rows), `jira_version_report_links` (0 links today) |
| Release readiness | **Implemented** (Phase 3) | `releaseAnalytics/readiness.ts` `assessReadiness` (factors scope, critical defects, QA sign-off, test evidence, freshness, completeness; Blocked > At risk > Unknown > Ready; advisory). **Extended, not duplicated**, in 6D |
| Requirements/stories ↔ tests | **Partial** | The `Test` link type connects some Task/Story items to Test Execution issues; what counts as a requirement or a test is not recorded anywhere, so it is an administrator mapping |
| Production incidents | **Missing as a source** | Jira `Problem/Incident` links exist (101) but their meaning is not recorded; Phase 5 found no incident source. Production impact is therefore an explicit, evidenced human classification |
| Delivery intelligence (Phase 5) | **Implemented** | CI/deployment/incident tables; Phase 6 does not duplicate them |
| Risk lifecycle and alert conventions | **Implemented** (Phase 4) | `risk_records`/`risk_events`; reused for quality risks |
| RBAC, assignee visibility, audit, switches | **Implemented** | Reused; no existing policy changed |
| **Test Completion Report permissions** | **Pre-existing exposure (not changed)** | Every `qa/test-report-completion` route gates on `access_performance` alone and never reads the visibility scope (findings F-1, F-2, F-3, documented separately in the Phase 3 security notes). Phase 6 **fails closed**: report-derived figures are available only to unrestricted viewers |

### Authoritative sources (verified against the repository, not assumed)

| Fact | Authoritative source | Status |
|---|---|---|
| What an issue/link/severity/label means for quality | An administrator-maintained mapping (`quality_source_mappings`) | Nothing assumed from a name; no mapping means Unavailable |
| Test evidence for a requirement/change | Jira links between mapped test or test-execution issues and the item | Live, derived from the existing sync (no new integration) |
| Test execution counts (planned/executed) | Test Completion Report progress points | Live **if reports exist**; evidence class `reported` (typed by a person) |
| Pass/fail/blocked/skipped counts, regression pass rate, automation coverage | **None** | **Unavailable**; an integration-ready adapter contract exists with a stub that returns Unavailable |
| Defect facts and history | Jira sync + Phase 3 history | Live; history facts only where history coverage is complete |
| Production impact of a defect | An explicit, audited human classification with written evidence | Suggestions from mapped incident links/labels are shown, never counted |

## 2. Architecture

```
Jira sync + Phase 3 history + Test Completion Reports   (existing; no new integration)
        │
        ▼  manual, bounded, idempotent materialisation (never scheduled)
quality_evidence_refs · quality_release_links · quality_execution_snapshots (append-only)
quality_source_coverage                      quality_source_mappings (admin: what names MEAN)
        │
        ├─ testcoverage/  requirement design vs execution coverage, snapshot-based execution coverage,
        │                 regression (Unavailable), automation (Unavailable), change coverage, effectiveness indicators
        ├─ defects/       volume, severity, aging, resolution time, reopen (history-gated), discovery, escapes
        │                 (human-confirmed only), density, patterns, release comparison, classification workflow
        └─ release/       the existing Phase 3 readiness EXTENDED with quality factors + nine rules → Phase 4 risk lifecycle
```

Principles enforced in code and tests: Unknown is never zero, never 100% and never healthy; zero planned is Unknown; planned, executed, passed, failed, blocked and skipped are separate; no per-test result is invented; a post-release Jira defect is not an escape; historical snapshots are immutable (database trigger) and corrections are new rows; no individual tester or engineer rankings; visibility is enforced in queries; every KPI documents formula, numerator and denominator.

## 3. Evidence model

| Class | Meaning | Examples |
|---|---|---|
| `observed` | Read from the source's own fields | Jira issue/link rows, a defect's severity |
| `reconstructed` | Rebuilt from other recorded events | Reopen from status history; change coverage from fix-version scope |
| `inferred` | A plausible association not stated by the source | Repeat-failure candidates; "suggested production impact" |
| `reported` | Typed into a Test Completion Report by a person | Planned/run progress points, sign-offs |
| `incomplete` | Computed from partial coverage, truncation or hidden evidence | A partly materialised dataset |
| `unavailable` | No source exists | Per-test results, automation |

Tables (migration `20261210000000_quality_foundation`, additive, 8 tables): `quality_source_mappings`, `quality_evidence_refs`, `quality_execution_snapshots` (append-only), `quality_release_links`, `quality_defect_classifications` (history kept), `quality_metric_snapshots` (append-only), `quality_sync_runs`, `quality_source_coverage`. Defect lifecycle events are **derived** from the existing Phase 3 `jira_issue_field_events` rather than duplicated. Quality risk evidence lives in the existing `risk_records`. Append-only is enforced by a database trigger, not only by code; a confirmed production escape is enforced by a CHECK (confirmed impact + release + written basis + a person).

## 4. Execution evidence: what the synced data can and cannot show

A bounded investigation of production Jira data (read-only) found for Test Execution issues: **2,429** in a Done-category, non-cancelled status; **1,148** of them with a resolution date; **no** stored resolution names, no structured outcomes, no relevant custom fields, **no** time-in-progress, and **no** history events (the Phase 3 backfill has not been run). **154** are linked to a defect they found.

| Evidence level | Available for execution state? |
|---|---|
| Observed (an outcome or a resolution name) | **No** |
| Reconstructed (history events) | **No** until the Phase 3 history backfill covers them |
| Inferred (Done category + resolution date; a linked defect) | Weak: a workflow status does not show that testing occurred |
| Insufficient | Done status alone |

Decision: **state stays `unknown`** for a Done execution unless history establishes the resolution; Phase 6 does not promote a Done status to "executed". Unknown is never counted as executed and never as failed; those requirements appear in the **"Not shown as executed"** bucket together with a `stateUnknownOnly` count saying how many are there only because of unknown-state executions, so denominators stay stable and drilldowns reconcile. **Dependency:** execution coverage becomes meaningful after the Phase 3 history backfill (not run, and not run by Phase 6). Report-based execution counts need real Test Completion Reports (none exist in production; none are fabricated).

## 5. KPI definitions, formulas and denominators

Each KPI's formula, numerator, denominator, eligibility, exclusions, evidence and limitation is exported as `DEFINITIONS` and rendered beside the number (`testcoverage/engine.ts`, `defects/engine.ts`, `overview/definitions.ts`, `release/readiness.ts` and `rules/engine.ts`). Summary:

**Requirement coverage (6B).** Eligible = issues of the mapped requirement type, visible, not deleted, not cancelled. *Design coverage* = eligible with ≥1 test-case evidence / eligible. *Execution coverage* = eligible with ≥1 execution evidence in state `executed` / eligible. The three buckets (no evidence / not shown as executed / executed) always sum to the eligible count and equal the drilldown totals. Zero eligible or no materialised evidence is Unknown, never 100%.
**Test execution coverage (reports).** From the latest `quality_execution_snapshots` row at or before the as-of date: executed = passed + failed (or the reported executed count when there is no split) / planned. Blocked, skipped and not-run stay in the denominator and are reported separately. Zero planned is Unknown. Restricted viewers: Restricted.
**Regression pass rate.** passed / (passed + failed) among executed regression tests; **Unavailable** without a regression snapshot that has both counts (no per-test results source exists).
**Automation coverage.** **Unavailable** (no automation evidence; never inferred from CI jobs).
**Change coverage.** Delivered requirement-type changes in a release with ≥1 executed execution evidence / delivered changes; `reconstructed`; needs a release and materialised evidence.
**Effectiveness.** Indicators only (defects found by tests, repeat-failure candidates, regression failure trend, confirmed escapes); there is **no composite score**.
**Defects (6C).** Defect set = mapped defect types, visible, counted once by key. Volume by day/week and severity (unspecified shown as its own value); aging buckets 0–7/8–14/15–30/31–60/61–90/90+ for open defects; resolution time = median/p90 of created→resolved for resolved non-cancelled defects (exclusions counted); **reopen rate** = defects with ≥1 done→not-done transition / defects resolved in the window, only for defects with complete history (others "history unavailable"; no history at all is Unknown); stage buckets (pre-release, known accepted, post-release, confirmed escape, unclassified) sum to the defect count; density = associated defects / delivered requirement-type issues in the same release, otherwise Unknown; patterns (parent epic, service, label ≥ N) are candidates, never causes.

## 6. Defect classification and production escape methodology

An **escaped defect** is counted only from a current `quality_defect_classifications` row with stage `production_escape`, which requires **(1)** confirmed production impact, **(2)** a release (the exposure window), **(3)** a person who made the call and **(4)** written basis (10–500 characters), all enforced by CHECK constraints and the API; classifying is audited (`quality.defect.classified`, before/after) and **supersedes** the previous row (history kept; snapshots never rewritten). Not escapes: known accepted defects; post-release discoveries without confirmed impact; pre-release defects; unclassified defects. A defect with an incident link type or a production-impact label (both administrator-mapped) is only a **suggestion** shown for a person to classify, never counted. Escape rate = confirmed escapes classified to a release and associated with it / defects associated with it, shown with the share of its defects that are classified (rate flagged incomplete otherwise; Unknown with no associated defect).

## 7. Release readiness policy (one engine)

`assessQualityReadiness` calls the existing Phase 3 `assessReadiness` **unchanged** for its six factors and appends quality factors, then orders them with the **same** shared `verdictOf` (a behaviour-preserving extraction): **Blocked** (any fail) **> At risk** (any warn) **> Unknown** (any required factor unknown) **> Ready**. Quality factors: requirement coverage, test execution, regression results, known accepted defects, automation evidence, escape history, defect classification. Policy: factors with no possible source today (regression results, automation evidence) are marked `required:false`: their Unknown is shown as **"Not assessed"** and does not hold the verdict forever, but a warn or fail from any factor always counts. Missing required evidence is Unknown, never Ready; partial visibility is Unknown; a critical unresolved defect blocks (existing factor). The result is advisory (`advisory: true`, the existing disclaimer): nothing approves or rejects a release and no write path to a release exists. Readiness pictures can be saved as append-only snapshots (same inputs hash, no duplicate).

**Quality risk rules (all default OFF):** `quality_unexecuted_critical_regression`, `quality_unresolved_critical_defects`, `quality_missing_qa_signoff`, `quality_incomplete_requirement_coverage`, `quality_high_blocked_tests`, `quality_stale_regression_evidence`, `quality_rising_production_escapes`, `quality_incomplete_defect_classification`, `quality_missing_release_evidence`. Thresholds, severities, minimum samples and windows are configurable (`quality.rules.config`, strict parse, audited); approaching at 80%; unknown/insufficient evidence is `unknown`, never `ok`. Findings reuse the Phase 4 `RiskFinding`/`risk_records` lifecycle (scope = release, one live record per rule and release, replay does not duplicate, concurrent evaluation leaves one, restricted viewers get a preview only). Recommendations are advisory prompts to investigate.

## 8. Authorization matrix

Existing policies unchanged. Capabilities (all require `access_performance`; per-user grants `quality_<name>`):

| Capability | admin | manager | supervisor | user |
|---|---|---|---|---|
| `quality.view` (aggregates, within scope) | ✔ | ✔ | ✔ | – |
| `quality.view_evidence` (drilldowns, history) | ✔ | ✔ | – | – |
| `quality.classify` (defect classification) | ✔ | ✔ | – | – |
| `quality.snapshot` (immutable snapshots; unrestricted viewers only) | ✔ | ✔ | – | – |
| `quality.manage_risks` | ✔ | ✔ | – | – |
| `quality.configure` (mappings, rule thresholds) | ✔ | – | – | – |
| `quality.ingest` (evidence materialisation) | ✔ | – | – | – |

Order of checks: session → capability → feature switch (404) → scope. Jira-derived data follows the Phase 3 assignee scope in SQL; evidence from an issue the viewer cannot see does not count toward their figures and only a "part of this evidence is outside your visibility" flag is shown. **Test Completion Report content and report-derived figures/snapshots are for unrestricted viewers only.** Restricted viewers get no seen-name lists, no project-wide counts and previews instead of stored risks. Responses are `private, no-store`, no shared cache (test-enforced).

**Pre-existing exposure, documented and unchanged:** every `qa/test-report-completion` route gates on `access_performance` alone and never reads the visibility scope (findings F-1/F-2/F-3). Phase 6 does not inherit it and fails closed; changing those permissions needs separate approval.

## 9. Feature switches and data operations

All default **off** (Settings → General → Atlassian → "Quality engineering intelligence (Phase 6)"): `quality.metrics_enabled` (Overview, Test Coverage, Defect Intelligence, Sources), `quality.release_enabled` (Release Quality, quality risks), `quality.ingestion_enabled` (manual evidence materialisation). Rules: `quality.rules.config` (absent = all off). Materialisation is manual and bounded (row budget default 20,000, max 200,000), idempotent, checkpointed, one running run per dataset, owner-token resume; a dry run writes only the run row; no scheduler exists. Source freshness is shown per dataset; `test_results` is always Unavailable. Navigation: four pages under the QA menu (Quality Overview at `/performance/quality/overview`, Test Coverage, Defect Intelligence, Release Quality); Sources is reached from the Overview setup checklist.

## 10. Metrics that need integrations that do not exist

| Metric | Needs |
|---|---|
| Regression pass rate; pass/fail/blocked/skipped counts per test | A per-test results source (adapter contract `TestResultsAdapter` exists; stub returns Unavailable) |
| Automation coverage | Per-test automation flags and automated execution results |
| Execution state of a Done Jira execution | The Phase 3 history backfill (resolution events), or a structured outcome field |
| Report-based execution coverage and sign-off | Real Test Completion Reports linked to versions |
| Production escapes, escape rate | Human classifications with written evidence (no incident source is connected) |
| Reopen rate | Phase 3 history backfill |

## 11. Known limitations

- Execution coverage is mostly Unknown until the Phase 3 history backfill runs; report metrics are Unknown until reports exist.
- Release links from fix versions are first-observed and not retracted if a fix version later leaves an issue; a later read re-checks the current set where it matters.
- A report progress point is snapshotted once per date: later edits to the same date do not appear (append-only).
- Defect-to-release association is only fix version, explicit link or admin statement (no affects-version data is synced).
- Loads are capped (5,000 requirements, 20,000 defects); beyond the cap evidence is flagged incomplete.
- The destructive-SQL CI guard test exempts this migration's `BEFORE UPDATE OR DELETE` append-only trigger events, as it does for the auth foundation migration; the real guard passes the file.
- Squad small-group suppression can be defeated by subtracting other rows from a total (stated in the definition).

## 12. Migration plan, deployment sequence, rollback and recovery

One additive migration; no backfill; no change to existing rows. Replay on a fresh database applies all migrations; the schema diff reports no drift.

Deployment sequence (needs separate approval; none executed): 1) back up and apply the migration with all switches off (`docker/deploy.sh`); 2) deploy; confirm menus unchanged and the Quality URLs answer "switched off"; 3) an administrator reviews Jira type/link/severity mappings in Sources (suggestions come from names actually seen); 4) turn on `quality.metrics_enabled`; 5) optionally turn on `quality.ingestion_enabled` and run a dry run, then a bounded run per dataset; 6) run the Phase 3 history backfill (separately approved) so reopen and execution state can be established; 7) classify defects; 8) turn on `quality.release_enabled`; 9) enable individual quality risk rules deliberately; 10) save snapshots when a release is published.

Monitoring: Sources shows coverage, last success and staleness per dataset; `quality_sync_runs` holds counters and errors; audit rows (category `quality`) record mappings, runs, classifications, snapshots and rule changes.

Rollback: switch the flags off (instant, data kept). Evidence refs and release links can be re-derived at any time. Full removal drops, in this order, `quality_metric_snapshots`, `quality_execution_snapshots` (their immutability triggers must be dropped first: `DROP TRIGGER … ; DROP FUNCTION quality_snapshots_immutable()`), `quality_defect_classifications`, `quality_release_links`, `quality_evidence_refs`, `quality_sync_runs`, `quality_source_coverage`, `quality_source_mappings`; quality risks in `risk_records` have `scope_type = 'release'` and `rule_id` starting `quality_`. Classifications are history, never deleted by the application.

## 13. Acceptance checklist

- [ ] Migration applies on a clean database and replays with no drift; the destructive-SQL guard passes it
- [ ] Evidence derivation is manual, bounded, idempotent; snapshots append-only (trigger)
- [ ] No fabricated coverage, results, escapes or confidence; missing data is Unknown/Unavailable, never 0 or 100%
- [ ] Unknown-state executions are never executed or failed; denominators stable; drilldowns reconcile
- [ ] Escapes only from audited human classifications; post-release and known-accepted are separate
- [ ] One readiness engine; missing required evidence never Ready; advisory only
- [ ] All switches and quality rules default OFF; no scheduled job or notification
- [ ] Restricted viewer sees no hidden defect, test, evidence, report, option or aggregate; Phase 6 fails closed where report permissions are broader
- [ ] Type-check, lint, build, unit, real-database, authorization and browser checks recorded with results and skips

(The boxes are ticked in the pull request once the reviewer has confirmed the evidence.)

## 14. Issue-type source of truth: organisation settings first

What a Jira issue type IS is defined once, in the organisation settings (Settings → General): **defect types** = `performance.defect_issue_type_names` plus `performance.bug_issue_type_names`; **test issue types** = `performance.digest.project.test_issue_types`; **container types** = `performance.digest.project.container_issue_types`. Phase 6 does not keep a second copy.

| Layer | Meaning | Where it lives |
|---|---|---|
| Identity | What the type is (defect, test, container) | Organisation settings (authoritative, read-only in Phase 6) |
| Role | What Phase 6 does with it: requirement, test case vs test execution, release tracker | `quality_source_mappings` (admin), limited to types consistent with the identity |
| Evidence eligibility | What a role can prove | Unchanged: a test execution type never proves a test passed; a defect type never proves an escape |
| Outcome availability | Whether pass/fail exists | Unchanged: Unavailable without a results source; Done with no known resolution stays Unknown |

Rules (`quality/mappings.ts`, one read point for every metric): `defect_type` is the organisation list; `test_type` and `test_execution_type` may only name organisation test types; `release_tracker_type` may only name a container type; `requirement_type` may not name a container, test or defect type. A saved mapping that contradicts the organisation settings is **not applied** and is listed as a conflict on the Sources page; saving one through the API is refused (409) with the reason. Existing rows are never deleted or rewritten, and nothing about evidence already materialised changes. No migration. If the organisation has configured no defect types at all, an admin's saved defect types are used.

The wider design (identity, roles, project-specific Task eligibility, metric eligibility, link and hierarchy rules, consumer matrix, activation strategy) is in [`docs/classification.md`](../classification.md); Phase 6 is the first consumer, at the identity level.
