# Confluence activity metrics in Team Breakdown

Date: 2026-07-29  
Status: Approved

## Goal

Add two columns to the Performance page **Team Breakdown** table:

- **Confluence Created** — distinct Confluence pages created in the selected date range, attributed to the page creator.
- **Confluence Updated** — distinct Confluence pages whose **current last update** falls in the selected date range, attributed to the current last updater.

Metrics must respect the same date filter as existing team metrics.

## Feasibility

**Feasible for v1** using Confluence Cloud REST + CQL. There is no Confluence integration in this repo today; Jira already stores Atlassian site URL + email + API token, which can call `{site}/wiki/rest/api/...`.

| Need | Available? |
| --- | --- |
| Page creator | Yes — CQL `creator` / `history.createdBy` |
| Creation date | Yes — CQL `created` |
| Last updater | Yes — `version.by` / `history.lastUpdated.by` |
| Last updated date | Yes — CQL `lastmodified` |
| Efficient date filter | Yes — CQL range on `created` / `lastmodified`, paginated search |

**Not available without heavier APIs:** every edit event in a range (version history or audit logs). v1 deliberately uses last-touched semantics for Updated.

## Decisions

| Topic | Choice |
| --- | --- |
| Updated definition | **A** — pages last-touched in range by that person (current last updater + `lastmodified` in range) |
| Space scope | All spaces the API token can see |
| Content types | Pages only (`type = page`) |
| Fetch strategy | Live CQL inside existing `/api/performance` team cache rebuild |
| Auth | Reuse Jira Atlassian credentials |
| Enablement | New setting `confluence.enabled` (default off); omit columns when off |
| Identity match | Atlassian `accountId` ↔ `jira_users.jiraAccountId` only |
| Row presence | Attach counts only to rows that already appear (require ≥1 Jira throughput issue); no Confluence-only rows |
| Failure mode | Non-fatal: Jira rows still return; counts `0`; `meta.confluence_warning` set |
| Visibility | Columns are factual (like task counts), not admin-only |

## Out of scope (v1)

- Counting every version/edit in the range (definition B/C)
- Space-key allowlist
- Blogposts, attachments, comments
- Email/fuzzy identity matching
- New Postgres tables or background Confluence sync
- Showing people who only have Confluence activity
- Separate async Confluence API for the table

## Architecture

```
GET /api/performance (cache miss)
  → loadIssues + buildTeamRows (existing)
  → if confluence.enabled + creds:
       CQL created-in-range  → Map<accountId, createdCount>
       CQL lastmodified-in-range → Map<accountId, updatedCount>
  → merge onto TeamRow via jiraAccountId
  → cache under existing logical key (dates already included)
```

### CQL (illustrative)

```
type = page AND created >= "YYYY-MM-DD" AND created <= "YYYY-MM-DD"
type = page AND lastmodified >= "YYYY-MM-DD" AND lastmodified <= "YYYY-MM-DD"
```

Paginate via `/wiki/rest/api/content/search` with expand sufficient to read creator and last-updater `accountId`. Use open end date = today when the UI omits `end_date`, matching team metrics.

### Aggregation

- Distinct pages only (one page → at most +1 Created and/or +1 Updated).
- Unmatched `accountId` values are ignored.
- Hard page-count / page-limit safety valve (same spirit as Jira search caps); if truncated, set `meta.confluence_warning`.

## Data model / API

Extend `TeamRow`:

- `confluence_created: number`
- `confluence_updated: number`

When `confluence.enabled` is false, omit these keys from the API payload (columns hidden). When enabled, always include numbers (including `0`).

Optional response meta:

- `confluence_warning: string | null` — permission errors, truncation, or Confluence unreachable.

Settings:

- `confluence.enabled` boolean, default `false`
- Test Confluence action in Settings → General (same card pattern as Test Jira), calling `/wiki/rest/api/user/current`

No Prisma migration.

## UI

In `TeamDashboard` Team Breakdown table:

- Column group **Confluence** with **Created** and **Updated**.
- Tooltip on Updated explaining last-touched-in-range (v1).
- Values refresh with the existing date filter fetch to `/api/performance`.

## Edge cases

| Case | v1 behavior |
| --- | --- |
| Multiple edits to same page | Counts as 1 Updated |
| Created before range, updated in range | Updated only (if they are current last updater) |
| Created in range | Created; Updated too if lastmodified still in range and they are last updater |
| Archived pages | Included if search returns them |
| Deleted pages | Not in search → not counted |
| Ownership / last-updater changes | Follows current creator / last updater fields |
| Permission-restricted pages | Invisible to token → not counted |
| Multiple Confluence accounts | Match `accountId` only; no email merge |

## Performance

- Two batched CQL streams for the whole period (not one request per user).
- Runs only on team cache miss / `refresh=true`; TTL = existing `cacheMinutesTeam`.
- Pagination + hard caps to bound worst-case latency.
- Confluence work parallelizable with `loadIssues` where practical; must not block forever on wiki size.

## Limitations / trade-offs

- **Updated undercounts** when someone edited in-range but a later edit (possibly outside the range, or by someone else) moved `lastmodified` / last updater away from them.
- Token visibility defines the universe of pages (personal/private spaces the service account can see are included).
- Cache miss latency increases when Confluence is enabled.
- People without a linked `jiraAccountId` never receive Confluence counts.

## Follow-ups (not v1)

- Definition B via version history or activity sync into Postgres (SCM-style) for fairer Updated counts.
- Space allowlist in Settings.
- Confluence-only contributors as Team Breakdown rows.

## Success criteria

- With `confluence.enabled` and valid Atlassian creds, Team Breakdown shows Created / Updated per member for the selected dates.
- Changing the date filter updates both columns after cache refresh.
- Disabling the setting hides the columns.
- Confluence outage does not break the rest of `/api/performance`.
