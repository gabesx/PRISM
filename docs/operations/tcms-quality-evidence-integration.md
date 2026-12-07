# TCMS as a Quality evidence source: integration design (design only)

Status (updated 2026-11-07): **design for a separate implementation decision. Nothing was built, created or changed.** TCMS integration is **parked**; when resumed the scope is requirement coverage and sign-offs only. Evidence below was collected read-only.

**Update: the supported API is the primary path.** The TCMS portal is `https://te-portal.allofresh.com/tcms` (base path `/tcms`; `/api/health` answers). A personal API token is accepted on read-only `GET /api/*` and returned counts identical to the database inspected earlier (3,740 test cases, 10 plans, 158 runs), so the API and that database are the same instance. List endpoints return everything (no pagination). Available now: test cases (with `jiraKey`, automation and regression flags), plans, runs with per-case outcomes (`/api/test-runs/{id}`), `reports/regression-runs` (24 runs with pass rate) and `/api/features`. **Not available:** regression and UAT sign-offs. They are rendered by Google-SSO-protected pages (`/sign-off/regression/{id}`, `/sign-off/uat/{id}`) and have no GET API; a token redirects to login. The recommended fix is two small read-only GET endpoints in `te-tcms` (list and by id for each kind, ~9 regression and ~8 UAT sign-offs, so no pagination needed) using the existing token check. Scraping the pages is not recommended (needs a user session; the `_rsc` payload is an internal format).

## E1. Environment identity (partly resolved)
Evidence found:
- The only application URL in the TCMS repository README is `https://tcms.allofresh.com` (build arg). It does not resolve from this machine, even on the VPN.
- The reachable database is a Cloud SQL MySQL 8.4 instance at `34.101.192.68`, reached through the OpenVPN profile named **"Stg TE"**. The endpoint is not recorded in any repository, document or script that was searched.
- The instance also holds databases named `load_test`, `loadtest`, `testing_cdc_connector`, `testreport`, `flutterreport`, `tms` besides `tcms`. This looks like a shared Test Engineering instance and is circumstantial only.
- The data is current (runs to 2026-11-04), which proves it is live data, **not** that it is production. Data freshness is deliberately not used to infer identity.
- `gcloud` is not installed here, so instance labels could not be read.
Resolved by the owner-supplied portal URL: the API behind `te-portal.allofresh.com/tcms` returns the same counts as the database, so the database is the portal's own. Whether the owner regards it as the production TCMS is the owner's statement; the "Stg TE" label describes the VPN route. Still required before any database account is created: the Cloud SQL instance name and labels from the console.

## E2. Least-privilege read-only access (proposed; do not execute)
**Finding:** the credential found in the Performance env file is a Cloud SQL **superuser** (full DML/DDL, replication, `cloudsqlsuperuser`). It must never be used by the application and should be rotated once a dedicated account exists. It was used here only for read-only inventory.

Proposed SQL for a human DBA to review (nothing was run):
```sql
CREATE USER 'perf_tcms_ro'@'<performance-host-egress-ip>' IDENTIFIED BY '<generated, stored in the Performance secret store>'
  REQUIRE SSL
  WITH MAX_USER_CONNECTIONS 2 MAX_QUERIES_PER_HOUR 20000 PASSWORD EXPIRE INTERVAL 90 DAY;
-- allowlisted tables only; no users, api_tokens, tokens, sessions, or any *_signoff free-text beyond the columns below
GRANT SELECT (id, feature_id, title, priority, severity, is_automated, automation_status, is_regression, jira_key, release_version, created_at, updated_at, deleted_at) ON tcms.test_cases TO 'perf_tcms_ro'@'<host>';
GRANT SELECT (id, test_plan_id, status, environment, build_version, is_regression, jira_key, started_at, completed_at, created_at, updated_at, deleted_at) ON tcms.test_runs TO 'perf_tcms_ro'@'<host>';
GRANT SELECT (id, test_run_id, test_case_id, status, started_at, completed_at, duration_seconds, updated_at) ON tcms.test_run_cases TO 'perf_tcms_ro'@'<host>';
GRANT SELECT (id, feature_id, title, jira_key, status, created_at, updated_at, deleted_at) ON tcms.test_plans TO 'perf_tcms_ro'@'<host>';
GRANT SELECT (id, squad_ids, jira_version_label, android_version, ios_version, app_type, state, updated_at, deleted_at) ON tcms.regression_signoffs TO 'perf_tcms_ro'@'<host>';
GRANT SELECT (id, squad_ids, app_version, environment, status, updated_at, deleted_at) ON tcms.uat_signoffs TO 'perf_tcms_ro'@'<host>';
GRANT SELECT ON tcms.features TO 'perf_tcms_ro'@'<host>';  GRANT SELECT ON tcms.squads TO 'perf_tcms_ro'@'<host>';  GRANT SELECT ON tcms.tribes TO 'perf_tcms_ro'@'<host>';
-- explicitly NO grants on tcms.users, tcms.api_tokens, comment/attachment tables, and no DDL/DML/EXECUTE/PROCESS.
```
Operational requirements: TLS required and verified (the instance already negotiates TLS); a **private route** (VPN or Cloud SQL private IP / Auth Proxy) with a host allowlist, never a public listener; a read replica if one exists; per-session `max_execution_time` of 20 s and `READ ONLY` transactions set by the client; connection cap of 2; the secret stored in the Performance secret store (`SETTINGS_ENCRYPTION_KEY`-protected setting or the host env), never in source, logs, PRs or documents; rotate every 90 days and on any staff change; revoke by `DROP USER`. The Performance **web container has no egress to this network by design** (firewalled), so the sync must run from the host (see E5).

## E3. Normalised evidence model (additive; separate from Jira evidence)
Dedicated tables, one per entity, each row carrying provenance `{source:'tcms', sourceEnv, sourceRowId, fetchedAt, runId}` and never overwriting Jira-derived rows:
- `tcms_test_cases` (id, title, priority, severity, automation_status, is_regression, release_version, deleted, updated_at)
- `tcms_case_requirements` (case id, **Jira key**, position): the parsed many-to-many link (see E4); not a single column
- `tcms_test_plans`, `tcms_test_runs` (environment, build_version, status, regression flag, run window), `tcms_run_case_outcomes` (run id, case id, **status in passed/failed/blocked/skipped/untested/in_progress**, completed_at)
- `tcms_signoffs` (kind regression/uat, state, jira version label, squads)
- `tcms_source_coverage` (dataset, last success, items, status: complete/partial/failed) feeding Data Health.
Rules: TCMS outcomes are a **new evidence kind** (`tcms_outcome`), distinct from `test_execution` (Jira activity). Jira Done is never read as TCMS Passed, and a missing TCMS outcome is never a failure. Design coverage becomes computable from `tcms_case_requirements` (visible test cases linked to requirements); the existing engine already treats "no visible test-case evidence" as Unknown (PR #157), so it flips to a computed figure by itself.

## E4. Identity reconciliation (verified read-only)
- 3,740 active cases, 2,027 with a `jira_key`. The column is **free text that often holds several keys**: 133 distinct values, of which **19 are multi-key lists (up to 6 keys) covering 337 cases**. The first-pass "19 unmatched" were these lists, not missing issues.
- Parsed: **165 distinct Jira keys, all 165 resolve to active issues in Performance** (none missing, none soft-deleted): 145 Stories (143 Done, 2 in progress), 10 Tasks, 6 Test Executions, 4 Epics.
- None of the known stale keys (CSE-1653, CSE-2142, CSE-3469, OD-1790, OPK-1084, GROWPAY-1815, RS-926) appears in TCMS.
- Ambiguity: a case may reference several requirements, and a requirement may have many cases (up to 49 on one key). Tasks, Test Executions and Epics are not requirements under the current mapping and must not be reassigned automatically.
- Not verified: whether any TCMS key was *moved* in Jira (the database cannot show it; Performance's own sync does not detect moves; see the stale-record tracking issue). 25 TCMS users have no `jira_email`, so identity is by Jira key only.

## E5. Architecture (smallest supported)
- **Host-side scheduled ingestion** (a script or LaunchAgent on the Mac mini, like the backup job) using the read-only account over the approved private route; the web container never connects to TCMS.
- **Bounded incremental sync** by `updated_at` watermark per table with a row budget and `deleted_at` handling; idempotent upserts keyed on `(source, source_row_id)` into the dedicated tables; no cross-database transaction.
- **Explicit provenance and source health:** `tcms_source_coverage` rows and Data Health entry (configured, last success, stale after 36 h, failed), restricted viewers see Restricted not counts.
- **Authorization:** TCMS data is organisation-wide evidence; reads follow the existing Quality scope rules (a restricted viewer sees only requirements in their scope; Test Completion Report style content stays unrestricted-only).
- **API first (confirmed reachable):** read-only GETs with a dedicated read-only token avoid database credentials entirely. Gaps: no sign-off GET endpoints, no pagination, and the token's role is not visible, so request a dedicated read-only user. The database route in E2 remains the fallback for sign-offs only.
- **Do not implement** until E1 (environment identity) and E2 (account and route) are approved.
