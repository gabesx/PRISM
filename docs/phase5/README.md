# Phase 5: Engineering Delivery Intelligence

Status: implemented locally on `feat/phase5-delivery-intelligence` (based on `origin/main` af64da7, which contains Phases 3 and 4). Not pushed, not merged, not deployed. Every Phase 5 switch ships **OFF**; no ingestion runs unless an administrator starts one by hand.

Sections marked *(filled at integration)* are completed from the stage reports once the stages land.

## 1. Existing capability audit (baseline af64da7)

| Capability | State | Evidence in the repository |
|---|---|---|
| GitHub PR/commit/issue/comment activity | **Implemented, flattened** | `scm_activities` (one row per event, JSON `metadata` string), `scm_repositories`, `scm_sync_runs`; `src/lib/scm/github.ts` (REST + GraphQL, retry/backoff, rate-limit handling), a daily scheduled SCM sync (`src/lib/scm/scheduler.ts`) |
| PR size and first-review time | **Partial** | `metadata.additions/deletions/first_review_at/reviewers` per PR row. Only the first 50 reviews/comments per PR; no review states, no ready-for-review or review-request events, no `closed_at`, no head/merge SHA, no PR-to-commit relation |
| Commits | **Partial** | REST commit list as activity rows; SHAs and subjects are not modelled for linking |
| GitLab / Jenkins | **Missing** | `provider` is documented as "github — the only provider mapped to the roster" |
| CI pipeline runs / jobs / queue time | **Missing** | No workflow-run or job data anywhere. Mentions of "pipeline" in the repository concern Jira release/QA reports |
| Deployment events and environments | **Missing** | "Deployment" in the repository means Jira release/version tracking (Phase 3). No deployment or environment record exists |
| Incidents | **Missing** | No incident table or integration. Jira "Bug" issues are defects, not incidents, and are **not** treated as incidents |
| Commit-to-deployment, deployment-to-incident links | **Missing** | Nothing to link |
| Jira issue to PR association | **Missing** | Issue keys are not extracted from PR titles, branches or commit subjects |
| Repository to squad mapping | **Missing** | Squads exist for people (roster, capacity memberships), not repositories. A name match would be unreliable, so repositories stay Unknown until mapped by an administrator |
| Jira sync, sprint and release analytics | **Implemented** (Phase 3) | Reused as is; untouched |
| Capacity, forecast, risk records and lifecycle | **Implemented** (Phase 4) | `risk_records`/`risk_events` and `src/lib/risks/store.ts` are **reused** for delivery risks |
| KPI Alerts conventions (severity, default OFF, thresholds, minSample, unknown) | **Implemented** | Followed by the delivery rules; no third notification system |
| RBAC, visibility scopes, settings, audit log, feature switches | **Implemented** | Reused; no existing policy changed |
| Existing background jobs | **Implemented** | SCM and Jira syncs are untouched; Phase 5 adds none |
| SCM dashboard / Events / Trends / Team / Workload UI | **Implemented** | Delivery pages follow the same design system; the existing Git Dashboard stays where it is |

### Authoritative sources (verified against the repository, not assumed)

| Fact | Authoritative source | Status |
|---|---|---|
| Pull requests, reviews, commits | GitHub (existing credentials in settings) | **Live adapter** (new, richer than the existing SCM sync; the existing sync is unchanged) |
| Pipeline runs and jobs | GitHub Actions REST | **Live adapter**, only for repositories that use Actions |
| Deployments and their statuses | GitHub Deployments API | **Live adapter**. Only repositories that create GitHub deployment records have any; others stay without deployment evidence |
| Production environment | An administrator-maintained list of environment names (`delivery.environments.config`) | Nothing is assumed production. Empty list means every environment is Unknown |
| Incidents | **None in the repository** | **Unavailable.** Contract and tables exist; no adapter is claimed live |

Live validation against real GitHub was not performed: it requires production credentials, and the Phase 5 boundary is mocked or bounded read-only validation. All adapters are tested with recorded fixtures and an injected `fetch`.

## 2. Architecture

```
GitHub (live)        GitLab/Jenkins/incident systems (contracts only)
   │                          │ return Unavailable + write coverage "unavailable"
   ▼                          ▼
src/lib/delivery/ingest   manual, bounded runs (request budget, checkpoint, heartbeat)
   │  idempotent upserts by stable external ids; source time ≠ ingestion time
   ▼
delivery_* tables  ── delivery_source_coverage (what each dataset really covers)
   │
   ├─ dora/     deployment frequency, change lead time, change failure rate, recovery time (+ rework: unavailable)
   ├─ prflow/   PR lifecycle (waiting vs active), size, throughput, abandonment, review bottlenecks
   ├─ cicd/     success rate, duration, queue time, retries, repeated failures, flaky *candidates*
   ├─ flow/     Issue → PR → Review → Merge → CI → Deployment → Incident, missing stages shown explicitly
   └─ rules/    nine deterministic rules (default OFF) → Phase 4 risk records (reused lifecycle)
```

Principles enforced in code and tests: pure deterministic engines (as-of date and ranges are inputs); Unknown is never zero and never healthy; evidence classes (observed, reconstructed, inferred, incomplete, unavailable) travel with every value; PR merge time never stands in for deployment time; CI failures never create incidents; no individual rankings; no benchmark or maturity labels; visibility enforced in queries.

## 3. Event schema (migration `20261201000000_delivery_foundation`, additive)

Fifteen `delivery_*` tables; nothing existing is altered except relation fields in the Prisma schema (no column changes). Source event time (`…_at`, `occurred_at`) is always separate from `ingested_at`. Replay keys are unique constraints; events are never rewritten from current state and never deleted to recover from a failure.

| Table | Purpose | Replay / uniqueness key |
|---|---|---|
| `delivery_repo_mappings` | Effective-dated, attributable repository → squad mapping (only explicit mappings count) | repository + squad + effective_from |
| `delivery_pull_requests` | One row per PR (state, size, base/head/merge SHA, source timestamps, evidence observed/reconstructed) | repository + number |
| `delivery_pr_events` | opened, ready_for_review, review_requested, review_submitted (with review state), commented, merged, closed, reopened | pull request + kind + external id |
| `delivery_commits`, `delivery_pr_commits` | Commits (SHA, authored/committed time, subject) and PR membership | repository + sha; pull request + commit |
| `delivery_issue_links` | Jira key found in branch, title or commit subject (exact pattern only), `jira_known` flag | pull request + key |
| `delivery_pipeline_runs`, `_jobs` | One row per run **attempt**, jobs with created/started/completed | repository + run id + attempt; run + job id |
| `delivery_deployments`, `_statuses` | Deployments as the provider names the environment; append-only status history | repository + provider + external id; deployment + external id |
| `delivery_deployment_commits` | Commits a deployment carried; evidence `direct_sha`, `compare_range` (reconstructed) or `explicit` | deployment + sha |
| `delivery_incidents`, `_events` | Incident records and lifecycle (no source connected yet) | source + external id; incident + kind + external id |
| `delivery_incident_deployments` | Deployment ↔ incident. Only `explicit_link` and `source_reference` can be `qualifying`; a DB CHECK forbids a qualifying `time_window_candidate` | incident + deployment |
| `delivery_sync_runs` | Manual bounded ingestion runs; partial unique index: one running run per dataset and repository | — |
| `delivery_source_coverage` | What each dataset really covers per scope (`repo:<id>`): status, covered window, last success, item count | scope + dataset |

Further CHECK constraints guard enumerations, time ordering (resolved ≥ opened, completed ≥ started), budgets and `merged ⇒ merged_at`.

## 4. Data source matrix

| Dataset | GitHub | GitLab | Jenkins | Generic deployment pipeline | Incident systems (Jira/PagerDuty/…) |
|---|---|---|---|---|---|
| Pull requests, reviews, commits | **Live** (GraphQL, mocked-tested) | contract only | n/a | n/a | n/a |
| Pipeline runs/jobs | **Live** (Actions REST) | contract only | contract only | n/a | n/a |
| Deployments + statuses | **Live** (Deployments API, only if the repository creates GitHub deployments) | contract only | contract only | contract only | n/a |
| Incidents | n/a | n/a | n/a | n/a | **Unavailable**: contract and tables exist, no adapter is claimed live |

Contract-only adapters are registered stubs: they make no network call, store no rows and write coverage status `unavailable`. Live GitHub behaviour was validated with fixtures and an injected `fetch`; no live call was made.

## 5. Metric definitions, formulas and evidence requirements

The formula, evidence requirement and limitation of every metric live in code as `DEFINITIONS` and are rendered next to the numbers: `src/lib/delivery/dora/definitions.ts`, `src/lib/delivery/prflow/engine.ts`, `src/lib/delivery/cicd/engine.ts`, `src/lib/delivery/rules/engine.ts` (`DELIVERY_RULES`). Summary:

**DORA (5B).** *Production* means only environments listed in `delivery.environments.config`; with none configured every deployment metric is **Unavailable**; unlisted environments are excluded and counted.
- **Deployment frequency** = production deployments whose first `success` status is in the period (half-open UTC); failed/error and incomplete (no terminal status) deployments are reported separately; rollbacks counted and flagged only when the source sets a rollback-of reference.
- **Change lead time** (unit: PR when linked, else commit) = first production `success` time of a deployment whose commit set contains any of the change's commits **minus** the earliest linked commit time; p50/p90 and histogram. PR merge time is never the end. Not-deployed, reverted (`Revert "`), cherry-picked (different SHA) changes are excluded and counted.
- **Change failure rate** = (production deployments ending failure/error **or** with a qualifying incident link) ÷ production deployments with a terminal status. **Unknown** when incident attribution coverage is missing; failed deployments are still shown separately. Time-window candidates are listed, never counted.
- **Failed deployment recovery time** = incident opened → resolved for qualifying failures; unresolved incidents are **censored** (listed with age so far, never zero, excluded from the median); failures without an incident have no recovery evidence and are not inferred from later deployments or CI.
- **Rework rate**: **Unavailable.** Would need explicit revert/defect-fix relationships between changes; follow-up commits are not rework.

**PR flow (5C).** A PR counts once (repository + number). Waiting clock starts at the last ready-for-review (else open). Qualifying review events: non-bot, non-author `review_submitted`/`commented` before merge/close. Time to first review; reviewer wait vs author response only when events support the split (else Unknown with a reason, undivided time shown); time in review; open→merge; open age; review rounds (= changes-requested reviews + 1); throughput; abandonment (closed unmerged); size distribution (change size, not effort); bottleneck shares at 24h/72h as parameters. Unknown below the minimum sample or without PR coverage. Nothing is ranked by person.

**CI/CD (5C).** Success rate = success ÷ (success + failure + timed_out) over completed attempts (cancelled/skipped/neutral reported separately). Duration (p50/p90), queue time (started − created), retry share, repeated failures (≥N distinct runs), freshness. **Flaky candidate** = same repository+workflow(+job) with a failed attempt followed by a success on the **same head SHA** across at least 2 commits; always labelled a candidate. A retry alone, or a pass on a different SHA, is never listed.

**Flow (5D).** Issue → PR → Review → Merge → CI → Deployment → Incident/Recovery; each stage `present | missing | disconnected | unavailable` with an evidence class. Stage durations are Unknown when an endpoint is missing; merge time is never used as deployment time.

**Rules (5D, all default OFF).** `delivery_long_review_wait`, `delivery_aging_unmerged_prs`, `delivery_repeated_pipeline_failures`, `delivery_pipeline_duration_increase`, `delivery_deployment_delay`, `delivery_high_change_failure_rate`, `delivery_long_recovery`, `delivery_throughput_decline`, `delivery_stale_source_data`. Configurable threshold, severity, minimum sample and window; `approaching` at 80%; missing or insufficient evidence gives `unknown`, never `ok`; missing coverage makes the stale-data rule breach. Findings use the Phase 4 `RiskFinding` shape and Phase 4 `risk_records`/`risk_events` lifecycle (one live record per rule and repository, acknowledge/dismiss ≥10 characters/resolve/reopen). Recommendations are advisory prompts to investigate, with no cause attribution.

**Unavailable metrics and what would enable them:** rework rate (explicit revert/defect-fix links between changes); change failure rate and recovery time (a connected incident source with deployment attribution, or administrator-confirmed explicit links); deployment metrics (repositories that create GitHub deployment records, and administrator-configured production environment names); reviewer-versus-author wait split (review-request and commit events for the repository); hour-based or person-level productivity (deliberately never provided).

### 5a. Deployment evidence ladder (what proves what)

| Level | Evidence | Stored as | Counts as a production deployment? |
|---|---|---|---|
| 1 | Source-control events: PR merged, commit on a branch, tag | `delivery_pull_requests`, `delivery_commits` | **Never.** Merge time is a code-integration event, not a release |
| 2 | Successful CI execution (workflow run concluded `success`) | `delivery_pipeline_runs` | **Never.** CI success proves the pipeline passed, not that anything was released |
| 3 | Deployment attempt: a deployment record exists for a commit and environment | `delivery_deployments` | No: an attempt is not a completed deployment |
| 4 | Verified successful production deployment: a deployment record in an environment an administrator has classified as production **and** a `success` status posted to it | `delivery_deployment_statuses` | **Yes**: the only thing counted by deployment frequency and the end point of lead time. It is *provider-reported*: it is as reliable as the system that posts the status, and the dashboard cannot check it against the running service |
| 5 | Rollback | `rollback_of_external_id`, only when the source states it | The GitHub deployments API has **no rollback field**, so the live adapter never sets it: a rollback appears as an ordinary deployment and rollbacks are reported as "not detected from GitHub data" |
| 6 | Production incident and recovery | `delivery_incidents` + events, linked to deployments only by `source_reference` or an explicit, evidenced, audited administrator link | Incident sources: **none connected**; so change failure rate and recovery time stay Unknown until one is |

What would enable the deployment-dependent metrics for a repository: (a) its pipeline creates GitHub deployment records and posts a status per deployment, (b) an administrator lists its production environment name(s), (c) a deployments ingestion run covers the window. What would enable change failure rate and recovery: an incident source mapped to deployments, or administrator-confirmed links. A manual link is an attribution claim, not a fact: it needs 10–500 characters of supporting evidence, is stamped with who and when, is refused for a deployment that began after the incident opened, is enforced by a database CHECK, and writes an audit row with the text; being close in time never qualifies.

## 6. Source coverage model

`delivery_source_coverage` (scope `repo:<id>`): `complete` = the whole window was fetched without a failed item or truncation; `partial` = something was fetched but not provably all (failed item, truncated nested connection, paused/stopped run); `failed` = the last attempt hit a fatal error (earlier covered range kept); `unavailable` = contract-only provider; **no row = Unknown (never fetched), not "nothing happened"**. A metric claims only what coverage supports: partial shows the value flagged `incomplete` with the covered window; none/failed/unavailable gives Unknown/Unavailable.

## 7. Authorization matrix

Existing roles and policies are unchanged; capabilities are added and still require `access_performance`. Extra per-user grants use `delivery_<name>`.

| Capability | admin | manager | supervisor | user |
|---|---|---|---|---|
| `delivery.view` (aggregates) | ✔ | ✔ | ✔ | – |
| `delivery.view_evidence` (drilldowns, history) | ✔ | ✔ | – | – |
| `delivery.manage_risks` (transitions, persisted evaluation) | ✔ | ✔ | – | – |
| `delivery.configure` (mappings, environments, rule thresholds, incident links) | ✔ | – | – | – |
| `delivery.ingest` (start/pause/stop/resume a run) | ✔ | – | – | – |

Order of checks on every route: session → capability → feature switch (404, so nothing is revealed to the unauthorised) → viewer scope. **Repository visibility** (`src/lib/delivery/scope.ts`), enforced in queries: unrestricted viewers see all repositories; a restricted viewer sees a repository only when it is currently mapped to a squad whose people they can **all** see (and that has ≥3 people). Unmapped repositories and partly visible squads do not exist for them: no rows, counts, options, coverage or totals. Author handles are shown to restricted viewers only for people they can see (via the roster GitHub login). Stored risks are for unrestricted viewers; restricted viewers get a live preview over their visible repositories. All responses are `private, no-store`, no shared cache is used (test-enforced), and an out-of-scope id returns the same 404 as a missing one. Administrative changes (mappings, environments, rule configuration, incident links, ingestion start/stop) write `audit_logs` rows in category `delivery`.

## 8. Feature switches

All default **off**, set in **Settings → General → Atlassian → "Engineering delivery intelligence (Phase 5)"**: `delivery.metrics_enabled` (Overview, DORA, PR & Review Flow, CI/CD Health, Sources), `delivery.reliability_enabled` (Reliability), `delivery.ingestion_enabled` (manual ingestion; independent of the others). Production environments: `delivery.environments.config`. Rules: `delivery.rules.config` (absent = every rule off). Switched off: menu entries are hidden, pages say so, APIs answer 404, nothing is read, fetched or written.

## 9. Navigation

Delivery menu: Delivery Overview (`/performance/delivery/overview`), DORA Metrics, PR & Review Flow, CI/CD Health, Reliability. The existing Git Dashboard is unchanged. Delivery sources (mappings, environments, coverage, ingestion, incident links) is an administrator page reached from the Overview setup checklist. The Overview lives at `/performance/delivery/overview` (with `/performance/delivery` redirecting) because feature hiding matches path prefixes: a parent path would hide its siblings.

## 10. Ingestion operations

Manual and bounded: an administrator with `delivery.ingest` starts a run for one dataset and one repository over a window of at most 366 days with a request budget (default 200, max 5,000), after turning `delivery.ingestion_enabled` on. A dry run makes at most one cheap request and stores only the run row. Runs checkpoint per page, heartbeat, honour pause/stop between items, retry with backoff, pause (not fail) when GitHub asks for a wait longer than 60 s, isolate a failing item from the run, and resume only when paused or stale (owner token prevents a revived worker from writing). One running run per dataset and repository. **No scheduler, cron or startup hook exists for Phase 5.** A stopped run is stored as `failed` with "Stopped by an administrator" (the status CHECK has no `stopped`).

## 11. Monitoring

Delivery sources shows per-repository, per-dataset coverage, last success and staleness; `delivery_sync_runs` holds counters and the last error; the `delivery_stale_source_data` rule (when enabled) flags stale or missing coverage; audit rows record who started, stopped or configured what.

## 12. Known limitations

- Retention: Phase 5 never deletes delivery events automatically; there is no purge job. Rows grow with ingested history, bounded by what administrators choose to ingest (a repository and window at a time). A retention policy (for example pruning pipeline jobs older than a chosen age) is a deliberate future decision, since deleting source events would also change past metrics.
- Foreign keys: delivery rows cascade from `scm_repositories`, so manually deleting a repository row would delete its delivery history. No application code deletes repositories (checked), and the existing SCM sync only upserts them.

- No incident source exists: change failure rate and recovery time are Unknown until incidents are connected or administrators link them explicitly. Jira bugs are deliberately not treated as incidents.
- GitHub deployment data exists only for repositories that create GitHub deployment records; nothing is assumed production until environment names are configured.
- Live GitHub behaviour is not validated against real GitHub (fixtures only).
- Rework rate is unavailable; GitLab, Jenkins and generic deployment pipelines are contract-only.
- GraphQL nested connections are capped (100 timeline items, 50 commits per PR); truncation is recorded as `incomplete`, not hidden. Compare-range deployment commits are capped at 250.
- Review events before a repository's covered window are not known; affected PRs are Unknown.
- Dry-run deployment plans are an upper bound (the API cannot filter by date).
- Delivery risks reuse the Phase 4 risk store, whose capability check is a Phase 4 capability; a thin shim grants it after the delivery gate has authorised the caller. The clean fix (an injected capability check) touches Phase 4 code and was left for review.
- Repository names longer than 100 characters are truncated in risk scope names and dedupe keys.
- The Reliability rule inputs and the DORA/PR/CI engines compute some figures independently from the same definitions; they are tested against each other's documented definitions but not yet unified in one module.
- Flaky detection is deliberately conservative (≥2 commits with same-SHA fail→pass); it is a candidate list, never a verdict.
- A stored risk's repository scope is by repository name, so a renamed repository starts a new record.

## 13. Migration plan, deployment sequence, rollback and recovery

Migration: one additive file (15 tables, constraints, one partial unique index), no backfill and no change to existing rows. Replay on a fresh database applies all migrations; the schema diff reports no drift.

Deployment sequence (needs separate approval): 1) back up; 2) `prisma migrate deploy`; 3) deploy with every switch off and confirm menus unchanged and Phase 5 URLs answer "switched off"; 4) an administrator maps repositories to squads and lists production environment names in Delivery sources; 5) turn on `delivery.metrics_enabled`; 6) optionally turn on `delivery.ingestion_enabled` and start one small, dry-run-first, budgeted run per repository and dataset; 7) turn on `delivery.reliability_enabled` and enable individual rules deliberately.

Rollback: switch the three flags off (instant, data kept). Full removal drops, in this order, `delivery_incident_deployments`, `delivery_incident_events`, `delivery_incidents`, `delivery_deployment_commits`, `delivery_deployment_statuses`, `delivery_deployments`, `delivery_pipeline_jobs`, `delivery_pipeline_runs`, `delivery_issue_links`, `delivery_pr_commits`, `delivery_pr_events`, `delivery_commits`, `delivery_pull_requests`, `delivery_repo_mappings`, `delivery_sync_runs`, `delivery_source_coverage`; delivery risks in `risk_records` have `rule_id` starting `delivery_`. Forward recovery after a failed run: ingestion is idempotent, so resume or rerun the same window; nothing needs deleting.

## 14. Acceptance checklist

- [ ] Migration applies on a clean database and replays with no drift
- [ ] Ingestion replay changes nothing but `ingested_at`; events never rewritten
- [ ] No deployment, incident or association is fabricated; merge time never stands in for deployment time
- [ ] Missing evidence is Unknown/Unavailable, never zero or healthy
- [ ] Restricted viewer sees no hidden repository, PR, pipeline, deployment, incident, option or aggregate
- [ ] No individual rankings; no benchmark or maturity labels
- [ ] All switches and rules default OFF; no scheduled job or notification added
- [ ] Type-check, lint, build, unit, real-database, authorization and browser checks recorded with results and skips

(The boxes are ticked in the pull request once the reviewer has confirmed the evidence.)
