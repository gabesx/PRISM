# People · Bug & Defects — AC split, Service grouping, Epic/Parent graph

**Goal:** On `/performance/people/[id]`, extend the **Bug & Defects** section with (1) an **AC-related vs non-AC-related** table, (2) a **per service/feature** grouping, and (3) an **Epic/Parent graph** — all over the person's reported bugs/defects in the selected range.

**Confirmed decisions:**
- AC-related is determined by **Jira labels**, modelled as three buckets — **AC / non-AC / unlabelled** — using two editable label sets: `performance.ac_related_labels` (default `["ac-related"]`) and `performance.non_ac_related_labels` (default `["non-ac-related"]`). A bug is AC if its labels hit the AC set, non-AC if they hit the non-AC set, else Unlabelled.
- Service/feature = a **custom field**, `jira.field_service` (id set in Settings; empty ⇒ service null).
- Epic = company-managed **Epic Link** custom field, `jira.field_epic_link` (default `customfield_10014`), with standard `fields.parent` as a fallback.
- We will **extend the sync pipeline now** to capture the new fields (schema migration + fetch + backfill).

**Migration ordering (critical):** the additive nullable columns must be applied to the DB **before** the code that selects them ships, or Prisma queries error against the live app. Apply via `npx prisma migrate deploy` (never `reset`) first, then land the code.

**Blast radius:** data ingestion + a Prisma migration on the real DB + a re-sync. Field ids are instance-specific and driven by Settings (like the existing `jira.field_*`).

---

## Open inputs needed before Task 2 (fetch) — defaults shown

| Input | Setting | Proposed default | Needed from you |
| --- | --- | --- | --- |
| AC label(s) | `performance.ac_related_labels` (new) | `["ac", "acceptance-criteria"]` | exact label string(s) used in Jira |
| Service/feature field | `jira.field_service` (new) | Jira **components** (`fields.components[].name`) | is "service" a component, or a custom field id? |
| Epic/Parent | `jira.field_epic_link` (new) + standard `fields.parent` | team-managed `parent`; epic-link `customfield_10014` fallback | team-managed (parent) or company-managed (epic link field id)? |

These are all configurable in Settings, so the code can ship with defaults and you set exact values there — but confirm so the defaults aren't wrong.

---

## Global constraints
- Reporter-attributed, same population as today's Bug & Defects (`qualityItems` by reporter display name, over the range). New breakdowns are cuts of that same set.
- New fields are **nullable/optional everywhere**; older synced rows lack them until re-synced, so every UI piece degrades to "Unknown"/empty, never errors.
- Field mapping is **settings-driven** (mirror `jira.field_*`). No hardcoded custom-field ids.
- Migrations: `npx prisma migrate dev` to author locally, `npx prisma migrate deploy` in prod. **Never** `migrate reset`.
- Cache version already bumps on backfill/settings; new reads ride the existing keys.

---

## File map

| File | Change |
| --- | --- |
| `prisma/schema.prisma` | `jira_issues`: `+ parentKey, parentSummary, parentType, labels`. `jira_table_history`: `+ parent, parent_summary, parent_type, labels, service`. (`service_id` already exists on `jira_issues`.) |
| `prisma/migrations/*` | generated migration (additive, nullable columns) |
| `src/lib/settings.ts` + `config.ts` | `+ performance.ac_related_labels`, `jira.field_service`, `jira.field_epic_link` |
| `src/lib/performance/jira.ts` | request `labels`, `parent`, `components`/service field, epic-link field; map into the live issue shape |
| `src/lib/performance/sync.ts` | persist `labels/parent/service` into `jira_table_history` |
| `src/lib/backfill.ts` | set `serviceId` (upsert service dimension) + `parentKey/parentSummary/parentType/labels` on `jira_issues`; optional rawPayload backfill for existing rows |
| `src/lib/performance/issues.ts` | `NormIssue += serviceName, parentKey, parentSummary, parentType, labels[]`; populate in all three load modes |
| `src/lib/performance/team.ts` | `QualityItem += service, parentKey, parentSummary, labels[], acRelated`; compute `acRelated` from `performance.ac_related_labels` |
| `src/lib/performance/personBugDefects.ts` (new) + test | pure: `splitByAc`, `groupByService`, `groupByParent` over `QualityItem[]` |
| `src/app/api/performance/quality-items/route.ts` | pass the new per-item fields through |
| `src/components/performance/PersonPerformanceView.tsx` | render the 3 new blocks in Bug & Defects |

---

### Task 1 — Schema + settings (migration)
- Add nullable columns (above). Author with `prisma migrate dev`; commit the SQL. Verify `prisma migrate deploy` is clean on a copy.
- Add the three settings + defaults; surface `performance.ac_related_labels` (list), `jira.field_service`, `jira.field_epic_link` in `GeneralSettingsForm`.

### Task 2 — Capture in the sync
- `jira.ts`: extend the `fields` array with `labels`, `parent`, the service field, and the epic-link field; map to the normalized issue.
- `sync.ts`: write the new columns into `jira_table_history`.
- `backfill.ts`: resolve/attach `serviceId` (service dimension upsert) and set `parent*`/`labels` on `jira_issues`. Where `rawPayload` is present, backfill existing history rows; otherwise the fields populate on the next sync.
- `issues.ts`: add the fields to `NormIssue` and populate them in live / history / DB loaders.

### Task 3 — Classification + pure aggregation
- `team.ts`: extend `QualityItem`; `acRelated = labels ∩ ac_related_labels ≠ ∅`.
- `personBugDefects.ts` (pure, tested):
  - `splitByAc(items)` → `{ ac: {...counts, severity, priority}, nonAc: {...} }`
  - `groupByService(items)` → per-service bug/defect counts (null → "Unassigned")
  - `groupByParent(items)` → per epic/parent bug/defect counts (null → "No epic")

### Task 4 — API passthrough
- `quality-items/route.ts`: include `service, parentKey, parentSummary, labels, acRelated` on each item. `ReportedItem` type in the view gains the same.

### Task 5 — UI (Bug & Defects)
1. **AC-related vs non-AC-related** table: two rows (AC / non-AC) × [Bugs, Defects, top severity]. Caption: "AC-related = labelled {labels}."
2. **Per service/feature** table: service → Bugs / Defects / total, sorted desc; "Unassigned" last.
3. **Epic/Parent graph**: inline-SVG horizontal bars (reuse the Workload/Charts pattern) of bug+defect counts per epic/parent, top N + "others".
- All three read from the already-fetched `reported` list — no extra request. Empty/"Unknown" states when fields are null (pre-re-sync).

### Task 6 — Backfill / re-sync + docs
- Run a sync so history carries the new fields; backfill the star schema. Document that historical rows before the re-sync show "Unknown".
- `npm test && npm run lint && tsc`.

---

## Manual test
1. A person with labelled AC bugs → AC row counts match; non-AC = remainder.
2. Service grouping totals reconcile to the overall Bugs+Defects count.
3. Epic/Parent bars sum to the same total; null parents fall under "No epic".
4. Before re-sync (old data): blocks render with "Unknown"/empty, no errors.
5. Change `performance.ac_related_labels` in Settings → AC split recomputes after cache bump.

## Out of scope
- Non-bug/defect issues in these breakdowns (Bug & Defects only).
- Editing labels/epics from the app.
- New Jira auth/permission changes.
