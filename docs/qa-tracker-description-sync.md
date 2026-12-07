# QA Defect Tracker: Jira description sync

The tracker's **Description** column shows the real Jira description. **Missing Description Fields** stays off
(`TRACKER_DESCRIPTION_SYNCED = false` gates only that validation; it no longer gates the description itself).

## Data model

`jira_issues.description TEXT NULL` (migration `20261220000000_add_jira_issue_description`).

| value | meaning | UI |
|---|---|---|
| `NULL` | never fetched | "Not synced" |
| `''` | fetched, Jira has none | "No description" |
| text | description (ADF flattened to text) | preview + Show more |

It is deliberately **not** in `jira_table_history` / the snapshot fingerprint: no history row is appended for a description,
and nothing is rewritten for unchanged issues. Writes use `IS DISTINCT FROM`, so an unchanged description touches no row.

## Rollout

1. Deploy, then run `npm run db:migrate`. The `ALTER TABLE ... ADD COLUMN` is nullable with no default, so it is metadata-only
   (no table rewrite, no long lock) and fully backward compatible. Old code ignores the column; rollback = leave it.
2. Normal syncs now request `description` and store it for every issue they touch (new, updated, and unchanged-in-history).
   An incremental sync only sees issues updated in its window, so **old issues stay "Not synced" until backfilled**.
3. **Automatic (production):** the hourly cron (`/api/cron/sync`) runs a bounded description backfill after the Jira sync, so
   nothing has to be run by hand. Each tick spends at most 90 s filling `NULL` descriptions (bug/defect types, 50 per Jira
   request, 300 ms apart), remembers its cursor in the setting `performance.description_backfill`, and continues on the next tick.
   A clean cycle rests for 24 h (then a no-op: no query, no Jira call); a cycle with failed batches restarts next tick. Progress
   is in the cron container log (`[cron] description backfill: ...`) and the `descriptionBackfill` field of the cron response.
   The production image has no `tsx`/`scripts/`, so the CLI below is for dev/CI or a one-off container.
4. CLI backfill (description-only, resumable, idempotent):
   ```
   npm run perf:backfill-descriptions -- --dry-run --limit 200   # read Jira, write nothing
   npm run perf:backfill-descriptions                            # bug/defect issues with NULL description
   ```
   Options: `--batch N` (1..100, default 50), `--delay-ms N` (default 300), `--limit N`, `--all-types`, `--refresh`
   (re-fetch existing), `--after-id N` (resume point; printed on every progress line). Safe to Ctrl-C and re-run: each batch is
   committed alone and a re-run only targets rows still `NULL`. Exit code 1 if any batch failed; re-run to retry exactly those.
   Issues Jira does not return (deleted/moved/no permission) are listed and stay `NULL`.

## Notes

- The list API returns only a ~240 char preview + `descriptionState` + `descriptionLength`; the full text is fetched on expand from
  `GET /api/qa/tracker/[key]/description` (same permission as the list, bug/defect scope only, `no-store`).
- Descriptions are capped at 200k chars with an explicit `[… description truncated]` marker.
- A description write failure never fails a sync; the row stays `NULL` and the backfill fills it.
