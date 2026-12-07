# Leave CSV import and notes on every reason

Date: 2026-08-31  
Status: Approved (conversation)  
Extends: [Leave reason, search, and range bulk actions](./2026-08-30-leave-reason-search-bulk-design.md)

## Goal

Admins and managers on **Team roster → On leave** (`/settings/squad?tab=leave`) can **upload a CSV** to add or overwrite leave ranges, using spreadsheet columns `Person`, `From`, `Until`, `Reason`, `Notes`.

They can also **keep a short note on every reason** (not only Other), and see that note in the leave list.

Expected SP still depends only on weekday leave days. Reason and notes do not change the math.

## Decisions

| Topic | Choice |
| --- | --- |
| Existing leave not in the file | Leave it. Import is **upsert only**. |
| Bad rows | Skip them. Apply valid rows. Return a per-row error list. Do not roll back successful upserts. |
| Dates | `YYYY-MM-DD` only. |
| Person | Unique case-insensitive **substring** match against Jira display names the actor may record leave for. 0 or 2+ matches → that row errors. |
| Reason | Map labels and stored codes (below). `On leave` / `On Leave` → `annual`. Unknown → row error. |
| Notes | Trim, max 80 characters, **stored for every reason**. `other` still requires a non-empty note. |
| Overlap | Last applied range wins (file order, then same as Save leave). |
| Auth | Unchanged: `canManagePersonLeave`; managers limited to their visibility slice. |
| Cap | Same 90-day inclusive range as POST. |

This spec **overrides** the 2026-08-30 rule that non-`other` reasons store an empty note. Schema is unchanged (`other_note` already exists).

## Reason map (CSV `Reason` column)

Compare after trim, case-insensitive.

| Input | Stored |
| --- | --- |
| `annual`, `annual leave`, `on leave` | `annual` |
| `sick`, `sick leave` | `sick` |
| `maternity` | `maternity` |
| `other`, `others` | `other` |

Anything else, including empty Reason → row error.

## CSV format

- First non-empty line is the header. Required columns (order-insensitive, trim, case-insensitive): `Person`, `From`, `Until`, `Reason`, `Notes`. Extra columns ignored.
- Delimiter: comma or tab (detect from the header line). Quoted fields with commas/newlines are supported.
- Empty data rows skipped.
- `From` and `Until` must be `YYYY-MM-DD`. `Until` on or after `From`. Inclusive range, same 90-day cap as Save leave.
- `Notes` may be empty except when stored reason is `other`.
- UTF-8. Optional BOM stripped. Max file size 1 MB.

Example:

```csv
Person,From,Until,Reason,Notes
TITIS SITI SUHARTINAH,2026-01-06,2026-01-06,On leave,cuti
```

`TITIS` uniquely matching that name is also valid.

## Person matching

Candidates = the same Jira user list already passed into `PersonLeaveEditor` (visibility already applied on the page). Server import **must re-check** `jiraUserInLeaveScope` and reject out-of-scope matches (403 for that row, not a silent skip of the whole file).

Let `q` = trimmed Person cell, lowercased. Matches = candidates whose `name.toLowerCase()` **includes** `q`.

- Exactly one match → that `jiraUserId`.
- Zero → error: person not found.
- Two or more → error: ambiguous person (include the matching names in the message, capped).

Empty Person → row error.

## Apply

For each valid row, upsert every calendar day in `[From, Until]` with that reason and note, same as `POST /api/settings/person-leave` (unique `(jira_user_id, on_date)`).

One `bumpCacheVersion` after all successful upserts (not per row). One audit event `performance.person_leave_updated` with `op: "csv_import"`, counts, and error count (not the full CSV).

If every data row errors, do not bump cache.

## API

**`POST /api/settings/person-leave/import`**

Auth: same as person-leave writes.

Body: `multipart/form-data` field `file`, or JSON `{ "csv": "<text>" }`. Prefer multipart from the file picker.

Success `200`:

```json
{
  "success": true,
  "savedRanges": 12,
  "savedDays": 40,
  "errorCount": 2,
  "errors": [{ "row": 4, "message": "Person \"Ani\" matches 2 people: …" }],
  "cache": { "version": 3 }
}
```

`row` is 1-based in the file (header is row 1). Cap `errors` at 50; `errorCount` is the full total.

`400` malformed request (not a file / empty body). `403` actor cannot manage leave. `422` missing/invalid header (no rows applied). `413` over size limit.

Do not add a browser loop of per-row POSTs as the import path.

## Notes on every reason (existing save paths)

`normalizeLeaveFields`:

- Always persist trimmed note for `annual`, `sick`, `maternity`, and `other` (empty allowed except `other`).
- Still reject notes longer than 80 characters.
- `other` still requires a non-empty note.

`POST` and `PATCH` stop clearing `otherNote` when reason is not `other`. Record leave and bulk “Change reason” always send the note field.

## UI (`PersonLeaveEditor`)

**Record leave**

- Notes input always visible (label **Notes**), not only when reason is Other. Placeholder can say optional except for Other.
- Save sends `otherNote` for every reason.

**List**

- Add a **Notes** column. Reason column stays the reason label only (stop stuffing Other’s note into the reason cell). Empty note → em dash or blank.
- Bulk change reason: notes field always available, same rules.

**Upload CSV**

- On the Record leave card: file input accept `.csv`, button **Upload CSV**.
- Hint: headers `Person, From, Until, Reason, Notes`; dates `YYYY-MM-DD`; existing leave not in the file is kept.
- Optional **Download template** with header row only.
- After upload: status like `Saved 12 ranges (40 days). 2 rows skipped.` plus the error list. Reload the leave list.

Permissions unchanged. Supervisors still cannot open On leave.

## Parser placement

Pure functions in `src/lib/performance/leaveCsv.ts` (parse + map reason + match person), unit-tested. Route applies DB upserts. No new npm CSV package unless parsing quoted fields is painful; a small splitter is enough.

## Out of scope

- English long dates (`January 6, 2026`) and Excel serial dates
- Replace-all or replace-per-person wipe
- Fuzzy / typo-tolerant name match
- Changing the 90-day cap
- Reason-specific expected SP
- Export of the current leave list (template header only is in scope)

## Success criteria

- Upload the example CSV (ISO dates, `On leave`, note `cuti`) and see one annual range with note `cuti` for the matched person.
- A second upload of overlapping dates overwrites reason/note; people not in the file keep their leave.
- `TITIS` matches one person; `Ti` matching two people errors that row only.
- Invalid date, unknown reason, missing Other note, range > 90 days → row error, other rows still save.
- Record leave and list show Notes for sick/annual, not only Other.
- Manager cannot import leave for someone outside visibility.
- Supervisor still cannot open On leave.
- Team/Workload expected SP still ignores reason and notes.

## Testing

- Unit: header detection (comma/tab), reason map, ISO-only dates, unique substring match, note rules, 90-day cap, quoted commas.
- Route tests: 403 out of scope, upsert + skip bad rows, no cache bump when all rows fail, header 422.
- Do not mutate production leave in verification runs; use Vitest. Manual check on localhost On leave tab with a fixture CSV.
