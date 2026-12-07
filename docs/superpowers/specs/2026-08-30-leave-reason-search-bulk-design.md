# Leave reason, search, and range bulk actions

Date: 2026-08-30  
Status: Draft  
Extends: On leave in expected-SP formula (person_leave_days)

## Goal

Managers and admins record **why** someone is away, find people quickly, and edit or delete **whole From–Until ranges** instead of one calendar day at a time.

Expected SP and utilisation still depend only on **how many weekday leave days** fall in the period. Reason does not change the math.

## Decisions

| Topic | Choice |
| --- | --- |
| Reasons | Fixed list: Annual leave, Sick leave, Maternity, Other |
| Other | Required short note, max 80 characters |
| Storage | Keep one row per person per date; add `reason` + `other_note` |
| Overlap | Last save wins (overwrite those dates) |
| List unit | Consecutive days, same person, same reason + note → one range |
| Checklist | One checkbox per range; bulk change reason or delete those ranges |
| Search | Type-to-filter person on the form; filter the list by name |
| Formula | Unchanged: weekday leave days shrink expected SP; reason ignored |

## Reasons

Stored values: `annual`, `sick`, `maternity`, `other`.

Labels: Annual leave, Sick leave, Maternity, Other.

Existing rows (no reason yet) migrate to `annual` with empty note.

If `reason` is not `other`, `other_note` is stored empty. If `reason` is `other`, note is required after trim.

## Schema

`person_leave_days` stays. Add:

- `reason` `String` default `"annual"`
- `other_note` `String` default `""`

Unique `(jira_user_id, on_date)` unchanged. Formula loaders keep selecting `jiraUserId` + `onDate` only.

## Grouping

Sort days by person, then date. A range continues while the next day is the calendar next day and `jiraUserId`, `reason`, and `other_note` match. A weekend or holiday **inside** the stored range still connects (those dates are stored). A gap of two or more calendar days starts a new range.

Example: 5–9 Jan sick, then 12–13 Jan sick → two ranges (10–11 missing).

## API (`/api/settings/person-leave`)

Auth and visibility unchanged (admin: all; manager: §2.4 slice). Writes still `bumpCacheVersion`.

**GET** — each day includes `reason` and `otherNote`. Client groups for display.

**POST** — `{ jiraUserId, startDate, endDate, reason, otherNote? }` (single `onDate` still allowed). Same 90-day cap. For each date in the inclusive range, **upsert** reason/note (overwrite).

**PATCH** — `{ reason, otherNote?, ranges: [{ jiraUserId, startDate, endDate }] }`. Updates every stored day in each range that belongs to that person. Skip dates with no row (do not create). 403 if any range person is out of scope. Empty `ranges` → 422.

**DELETE** — body `{ ranges: [{ jiraUserId, startDate, endDate }] }` deletes stored days in those inclusive windows. Keep `?id=` for a single row if already used; the UI uses ranges. 403 out of scope.

## UI (`PersonLeaveEditor`)

**Record:** person combobox (filter names as you type), From, Until, reason select, Other note when Other, Save leave.

**List:** search box filters ranges by person name. Columns: checkbox, person, From, Until, reason (Other shows the note), calendar-day count, remove (that range).

Toolbar when any box is ticked: Change reason (same select + Other note) and Delete. Confirm delete. Select-all applies to **visible** (filtered) ranges.

Managers still only see people in their visibility.

## Out of scope

- Reason-specific expected-SP or KPI
- HR/payroll export
- Partial-day leave
- Expanding a range into per-day checkboxes
- Changing the 90-day save cap

## Success criteria

- Save a range with a reason; overlapping save updates those days to the new reason/note.
- List shows one row per consecutive same-reason stint, not one row per day.
- Search finds a person in the picker and filters the list.
- Tick several ranges, change them to Sick leave, or delete them, in one action.
- Team/Workload expected SP still drops only with weekday leave count, regardless of reason.
- Supervisor still cannot open On leave.
