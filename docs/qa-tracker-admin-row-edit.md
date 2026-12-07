# QA Defect Tracker: administrator Edit and Delete of a row

Administrators (`role === "admin"`) see an **Edit** button on every row of every tab, and a **Delete** button on rows in the active tabs
(Incomplete Fields, All Issues, No Test Execution Link). Nobody else sees them, and the server refuses them regardless of the UI.

## Edit (writes directly to the database)

`GET /api/qa/tracker/[key]/edit` returns the row's editable values, a `version` and the dropdown choices;
`PATCH /api/qa/tracker/[key]/edit` with `{ version, changes, confirm: true }` saves only what changed.

- **Editable fields** (an allow-list; naming any other column is rejected with 422): summary, status, issue type, assignee, reporter,
  owner, parent key, parent summary, severity, service, labels, description, created date, end date. Status, type, severity, service and
  people are chosen from **existing** values by id (never free text); the issue type must be one of the tracker's bug/defect types.
  Never editable: ids, issue key, timestamps, the Jira deletion flags (`jira_*`), the archive flag (`deleted_at`), history.
- **Concurrency:** the editor sends the row's `version` (its `updated_at`). If the row changed since it was opened (a sync, another
  administrator) the save is refused with 409 instead of overwriting it.
- **Audit:** `audit_logs` row `performance.tracker_row.edit` written in the same transaction as the update (user, time, changed fields with
  before/after; long text is clipped in the audit copy). A no-change save writes nothing.
- **Not durable against Jira (by design, and the dialog says so):** the sync rewrites an issue's row from its history snapshot whenever that
  issue changes in Jira, and a full rebuild rewrites every row, so an edited field can revert. `jira_table_history` is never touched, so
  dashboards that read Jira history (the default mode) do not show edits. The description is not part of history, so it survives rebuilds.
  After an edit the cache version is bumped so star-schema readers refresh.

## Delete (a soft delete, never a hard delete)

The Delete button is the existing "Mark as Deleted" with `force: true`: the row moves to **Deleted Issues**, nothing is removed, an
administrator can **Restore** it, and it is audited (`performance.deleted_issue.mark`, `forced: true`, the live Jira check result). The
live Jira check still runs but does not block: if Jira **still has the issue** the delete goes ahead with a warning, because the next sync
that returns the issue restores it (Jira is the authority on existence). For an issue Jira no longer has, the delete sticks.

## Not covered

No hard delete of a row, no editing of ids/foreign keys/timestamps/flags, no bulk edit, and edits are not protected from being overwritten
by Jira (a "locked field" mechanism would need a migration and a change to the sync writer; deliberately not done).
