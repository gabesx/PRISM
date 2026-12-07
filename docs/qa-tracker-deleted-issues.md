# QA Defect Tracker: Jira-deleted issues

The tracker lists **active** issues by default and has a separate **Deleted Issues** tab for issues Jira confirmed deleted. Nothing is
ever removed from the database; deletion is a flag.

## Audit: how deleted Jira issues were handled before

- **Nothing detected Jira-side deletion.** The sync is search-based (`/search/jql`, windowed by date, paged). An issue deleted in Jira
  simply stops appearing; its last snapshot stays in `jira_table_history` and its row stays in `jira_issues`, indistinguishable from an
  issue that was merely not in the window.
- `jira_issues.deleted_at` already existed but means **"archived: absent from raw history"**. Its only writer is `backfill --reset`
  (`archiveOrphans`), it is set from local data (never from Jira), and ~30 readers depend on it. It is **not** reused: overloading it
  would conflate "archived orphan" with "deleted in Jira", and a normal rebuild (`deletedAt: null` on upsert) would un-delete.

## Data model (migration `20261221000000_add_jira_issue_deletion_tracking`)

Three nullable columns on `jira_issues` (metadata-only `ADD COLUMN`, no default, no rewrite, no backfill; fully backward compatible):

| column | meaning |
|---|---|
| `jira_deleted_at` | `NULL` = active. Set when a reconciliation **confirmed** the issue is gone from Jira. Cleared if it returns. |
| `jira_verified_at` | last time Jira answered authoritatively (exists or missing); `NULL` = never verified. |
| `jira_missing_since` | first check that found it missing. Deletion is confirmed only by a **later** check. |

Indexes: `(jira_deleted_at)` for the tabs, `(jira_verified_at, id)` for the reconciliation queue. (Plain indexes, because the repo's
schema-drift check requires everything to be representable in `schema.prisma`.)

## Reconciliation strategy (`deletionReconcile.ts`)

An independent job that **asks Jira**. It never uses a sync response: absence from an incremental, windowed or paged result is not
evidence of anything, and `sync.ts` has no code path that sets a deletion flag.

For each batch of issues due a check (never verified, last verified > 7 days ago, or "missing once" and due a re-check):

1. **Batch search** `issuekey in (...)`: the issues Jira returns exist. (If JQL rejects specific keys as nonexistent, those are looked up
   individually and the rest re-searched; an unattributable 400 falls back to per-issue lookups.)
2. Anything not returned gets a **direct lookup** `GET /issue/{key}`: 200 = exists (a *moved* issue answers under its new key, so it is
   not deleted); 404 = gone *or hidden*; 401/403 = **abort the run**; 429/5xx/timeouts = unverifiable (`jiraFetch` already honours
   `Retry-After` and retries).
3. Jira answers 404 both for a missing issue and for one the account cannot see, so a 404 only counts as **missing** if the account is
   shown to have `BROWSE_PROJECTS` on that issue's project (`/mypermissions`). Otherwise it is unverifiable ("inaccessible").
4. **Candidates, not deletions**: the first "missing" records `jira_missing_since`; later checks keep re-verifying it (and clear it if Jira
   shows the issue again). By default the job **never sets `jira_deleted_at` itself**: a repeatedly-missing issue stays a "potentially
   deleted" candidate for an administrator to confirm. The old behaviour (second sighting >= 24 h later confirms automatically) still
   exists but only runs when `performance.deleted_issue_reconcile_auto_confirm` is explicitly `true`; it is off by default.
5. **Unverifiable answers write nothing at all** (not even `jira_verified_at`), so those issues stay queued.
6. Guards: a batch where >= 10 and more than half look missing is treated as a Jira/permission problem and held back; per-run cap on
   newly confirmed deletions (200); time budget per cron tick (60 s); issues whose project cannot be confirmed browsable are never
   deleted (this includes wholly deleted projects: they stay "inaccessible" and need a manual decision).
7. **Restore**: a sync that *returns* an issue clears its deleted/candidate flags (positive evidence only; the reverse direction does not
   exist) and writes an audit row; an administrator can also restore (below). The job itself no longer re-checks issues marked deleted.
8. **Resumable + idempotent**: verified issues leave the queue, so a re-run continues with what is left and a finished cycle is empty.
   Archived rows (`deleted_at`) and issues marked deleted are out of scope. Scope is the tracker's bug/defect types.

Residual risk, stated plainly: an issue hidden from the integration account by *issue-level security* while the account can browse its
project looks identical to a deletion. The two-sighting rule and the majority guard limit blast radius; the flag is reversible and
nothing is lost.

## API and UI

- `GET /api/qa/tracker`: default and every existing tab list **active** issues only; counts, filter options, project chips and the year
  list are computed from the active set. New `tab=deleted` lists the deleted set (default order: most recently detected first; same
  filters, sorting, paging, year). `tab_counts` gains a `deleted` key and rows gain `assignee`, `jiraDeletedAt`, `jiraVerifiedAt`
  (additive; no existing field changed).
- **Deleted Issues** tab: key (plain text, no Jira link), summary, original status, assignee, reporter, project, created, deletion
  detected, last verified, and the description (expandable; `/api/qa/tracker/[key]/description` also serves deleted issues).
- Tab order: **Incomplete Fields** (default, unchanged) | All Issues | **Deleted Issues** | No Test Execution Link.

## Downstream impact review (not changed)

Only the tracker is changed. Dashboards and reports are **unchanged**, deliberately:

- The default read mode (`performance.use_jira_table_history = true`) reads `jira_table_history` snapshots, which this work does not
  touch, so Jira-deleted issues still count there exactly as before.
- Star-schema readers (`issues.ts` database mode, `projectStatus`, `forecast`, `risks`, `workload/distributionLoad`, `quality/*`,
  `qa/rituals/in-progress`) filter on `deleted_at` only and also still count them.

Whether a Jira-deleted issue should drop out of workload, forecast, release-quality counts etc. changes historical numbers and is a
product decision, so it is left for a follow-up that can use `jira_deleted_at is null` as the filter.

## Rollout (nothing below has been run in production)

1. Merge and deploy (`docker/deploy.sh --dry-run`, then `docker/deploy.sh`): applies the additive migration. The reconciliation ships
   **OFF**, so behaviour is unchanged: no Jira calls, no flags, an empty Deleted Issues tab.
2. **Dry run first.** Set the mode and let the hourly cron walk the table once (60 s per tick; 15 s settings cache):

   ```
   docker exec performance-db-1 psql -U performance -d performance -c \
     "insert into settings (key, value, updated_at) values ('performance.deleted_issue_reconcile', '\"dry_run\"', now())
      on conflict (key) do update set value = excluded.value, updated_at = now()"
   ```
   Findings accumulate in the setting `performance.deleted_issue_reconcile_dry_run` (`checked`, `missing` keys, `unverifiable`,
   `suspiciousBatches`, `completedAt`) and the cron log. Nothing is written to `jira_issues`. Read it with:
   `select value from settings where key = 'performance.deleted_issue_reconcile_dry_run'`.
3. **Review the findings**: the `missing` keys should be ones you can confirm were deleted in Jira; `unverifiable`/`suspiciousBatches`
   should be small. If not, stop here.
4. Switch to `"on"` (same statement). The first cycle verifies every issue (~330 batch requests for ~33k issues plus per-issue lookups
   for the few missing); first sightings are recorded, and confirmations happen >= 24 h later. Nothing appears in Deleted Issues
   until the second sighting. Watch `[cron] deleted-issue reconcile: ...` in the cron container log.
5. **Rollback**: set the mode back to `"off"`; to also undo flags: `update jira_issues set jira_deleted_at = null,
   jira_missing_since = null` (data is untouched, so this fully restores the previous view). The columns can stay.

## Operations

Settings the job uses (all in the `settings` table; none has a UI):

| key | purpose |
|---|---|
| `performance.deleted_issue_reconcile` | mode: `off` (default) / `dry_run` / `on` |
| `performance.deleted_issue_reconcile_last` | summary of the last run (any mode) + the 48 most recent runs: `at`, `durationMs`, `checked`, `newMissing`, `confirmedDeleted`, `restored`, `unverifiable`, `aborted`, `anomaly`, and a sample of the keys found missing |
| `performance.deleted_issue_reconcile_auto_confirm` | `true` lets the job mark repeatedly-missing issues deleted itself. **Absent/false (default): it never does.** |
| `performance.deleted_issue_reconcile_alert` | set when the anomaly breaker trips; **`on` stays halted until you delete this row** |
| `performance.deleted_issue_reconcile_lease` | overlap guard; expires on its own (run budget + 3 min), never needs manual cleanup |
| `performance.deleted_issue_reconcile_dry_run` | dry-run cursor and findings |

- **Overlap:** a tick takes the lease with one atomic statement; a second tick (overlapping cron, a manual trigger, a slow previous
  tick) does nothing and reports `another reconcile run is in progress`. A crashed holder blocks nothing for longer than the lease.
- **Anomaly breaker:** the per-batch majority guard cannot see a flood spread thinly across batches, so a run also stops when it finds more
  **first sightings** (newly missing issues) than `max(25, 1% of the queue)`. The batch that tripped it records nothing; the run raises
  the alert and `on` halts. Re-checks of candidates already awaiting review are deliberately **not** counted, so a growing review backlog
  never halts the job (`pendingReview` in the run summary shows how many candidates a run touched). To resume after review:
  `delete from settings where key = 'performance.deleted_issue_reconcile_alert'`.
- **Cron log:** the cron container logs the first 400 characters of the response, so the compact reconcile and backfill results now come
  first in it (`deletionReconcile: {ran, reason, checked, newMissing, confirmedDeleted, restored, unverifiable, anomaly}`).

Read the last run:

```
docker exec performance-db-1 psql -U performance -d performance -At -c \
  "select value from settings where key = 'performance.deleted_issue_reconcile_last'"
```

## Administrator-controlled deletion (manual workflow)

Deletion is a human decision. The reconciliation only **discovers** missing issues; an administrator turns a candidate into a deleted
issue. (Automatic confirmation is off by default; see `performance.deleted_issue_reconcile_auto_confirm`.)

| step | who | effect |
|---|---|---|
| discovery | the job | first "missing" sets `jira_missing_since` -> the issue is a **potentially deleted candidate**. It stays active in every other view and metric. |
| **Mark as Deleted** | administrator, after a confirmation | sets `jira_deleted_at`; the issue moves to Deleted Issues and is excluded from further reconciliation checks. |
| **Restore** | administrator, after a confirmation | clears `jira_deleted_at` and `jira_missing_since`, stamps `jira_verified_at` (so it is not instantly re-flagged); the issue is active again and rejoins the queue (a genuinely deleted issue becomes a candidate again after the 7-day re-verification). |
| returning issue | normal sync | a sync that returns an issue restores it (audited as a system action). |

- **Tabs:** Incomplete Fields | All Issues | **Potentially Deleted** (administrators only) | **Deleted Issues** | No Test Execution Link.
  Potentially Deleted lists `jira_missing_since IS NOT NULL AND jira_deleted_at IS NULL`, longest-missing first, with a Mark as Deleted
  button per row. Deleted Issues shows who marked each issue and when (from the audit log; "System" when the optional automatic
  confirmation did it), and a Restore button for administrators.
- **Permissions (server-side):** `role === "admin"` only (the field-settings/alerts pattern). Anyone else gets 403 on
  `POST /api/qa/tracker/[key]/deletion` and on `GET /api/qa/tracker?tab=potentially_deleted`; for them the tab count is 0, the candidate
  set is never queried and the UI hides the tab and buttons. The POST also requires an application/json body (no cross-site form post),
  refuses `Sec-Fetch-Site: cross-site`, and requires `confirm: true` in the body.
- **Live Jira check on Mark:** before marking, the server asks Jira (batch search, direct lookup, Browse-permission check): if Jira **still
  has the issue** it is *not* marked, the candidate flag is cleared and the attempt is audited (`mark_blocked`); if Jira says it is missing
  it proceeds; if Jira cannot be reached it proceeds and the audit row records `unverifiable: <reason>`.
- **Audit** (`audit_logs`, written in the same transaction as the change): `performance.deleted_issue.mark`, `.restore`, `.mark_blocked`
  (acting administrator in `user_id`, time in `created_at`, `resource_type = jira_issue`, `resource_id = <key>`, before/after state, details
  with the Jira check result) and `performance.deleted_issue.restored_by_sync` (no user).
- **Races and repeats:** both updates are conditional on the expected current state, so a double click or two administrators racing give
  one winner (the other gets 409) and exactly one audit row.
- **Unchanged:** `jira_table_history` is never touched; `deleted_at` keeps its "archived orphan" meaning; dashboards and reports still
  read exactly what they read before. Candidates stay active until an administrator decides; deciding changes only this tracker.

### Rollout (nothing here is deployed or run)

1. Merge and deploy #186 first (it gates automatic confirmation, default off). **Before the 17:30 UTC tick on the day after the first
   reconcile run, otherwise the deployed pre-#186 code would auto-confirm the first candidates.**
2. Then this change. No migration. The 5 current candidates simply appear in Potentially Deleted for an administrator to review.
3. Rollback: revert the deploy; flags can be cleared with `update jira_issues set jira_deleted_at = null, jira_missing_since = null`
   (data is untouched).
