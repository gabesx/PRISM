# PR cycle time stages (open → first review → merge)

Date: 2026-07-28  
Status: Implemented

## Goal

Show a dashboard **PR cycle time** card with two median stages from real GitHub data:

1. **Open → first review**
2. **First review → merge**

Layout matches the existing KPI/card style (hours + period-over-period %, sample sizes). Avoid meaningless % spikes when the prior baseline is near zero.

## Decisions

| Topic | Choice |
| --- | --- |
| First review signal | Earliest non-author review **or** issue/PR comment (whichever comes first) |
| Persistence | Enrich PR `metadata` at sync with `first_review_at` (no new DB columns) |
| Aggregation | Median hours per stage, current vs prior period |
| % change | Hide (`—`) when prior median &lt; 0.1h or prior sample is 0; otherwise normal % (cap display at ±999% if needed) |
| Sample footer | Count of merged PRs **with** `first_review_at` in each period |

## Dependencies

- Existing GitHub SCM sync (`src/lib/scm/github.ts`) writing PR rows to `scm_activities`
- Dashboard payload builder (`src/lib/performance/scmDashboard.ts`) and GitHub dashboard UI
- GitHub token with permission to read PR reviews and comments

## Data model

No Prisma migration. Extend PR activity `metadata` JSON:

```json
{
  "number": 123,
  "created_at": "ISO-8601",
  "merged_at": "ISO-8601|null",
  "first_review_at": "ISO-8601|null"
}
```

`first_review_at` is null when no non-author review/comment is found. Those PRs are excluded from stage medians (and from the stage sample counts).

## Sync enrichment

During GitHub PR sync, for each PR in the sync window:

1. Fetch (best-effort; skip on failure without failing the whole sync):
   - `GET /repos/{repo}/pulls/{n}/reviews`
   - `GET /repos/{repo}/pulls/{n}/comments` (inline review comments)
   - `GET /repos/{repo}/issues/{n}/comments` (conversation)
2. Collect timestamps where `user.login` (case-insensitive) ≠ PR author login.
3. Set `first_review_at` to the earliest such timestamp (ISO string), or null.
4. Persist on the PR event metadata alongside existing `created_at` / `merged_at`.

Existing rows pick up `first_review_at` on the next sync that re-upserts those PRs (no separate backfill job required in v1).

## Metrics

For merged PRs in a period with valid `created_at`, `first_review_at`, and merge time (`merged_at` or `occurredAt`):

| Stage | Formula |
| --- | --- |
| Open → first review | `(first_review_at - created_at)` in hours |
| First review → merge | `(merged_at - first_review_at)` in hours |

- Use **median** of each stage’s hour list for current and prior periods.
- Round display values to 1 decimal hour.
- Period-over-period `%`: `(current - previous) / previous * 100`, but return null (UI shows `—`) when `previous < 0.1` or previous sample size is 0.
- Lower is better for coloring (same invert-delta convention as cycle time today).

## API / payload

Extend dashboard payload with a dedicated object, e.g.:

```ts
pr_cycle_time: {
  open_to_first_review_hours: number | null;
  open_to_first_review_previous: number | null;
  open_to_first_review_change_pct: number | null;
  first_review_to_merge_hours: number | null;
  first_review_to_merge_previous: number | null;
  first_review_to_merge_change_pct: number | null;
  sample_current: number;
  sample_previous: number;
}
```

Keep existing coarse `cycle_days` KPI unless/until UI replaces it; the new card is the stage breakdown.

## UI

**PR cycle time** card on the performance dashboard (Trends area):

- Title: “PR cycle time”
- Subtitle: “median, PRs merged this period”
- Two rows: Open → first review / First review → merge (value in hours + % or —)
- Footer: `{sample_current} PRs this period · prior: {sample_previous}`
- Empty / insufficient data: show em dashes for values when sample is 0

Visual language: match existing dashboard cards (slate borders, red/green delta for worse/better).

## Out of scope (v1)

- GitLab first-review enrichment
- Formal GitHub review-only (APPROVED / CHANGES_REQUESTED) filter
- Per-PR drill-down list
- Dedicated historical backfill script beyond normal sync re-upsert

## Success criteria

- After a GitHub sync, merged PR metadata includes `first_review_at` when a non-author comment/review exists.
- Dashboard card shows two median stage times from that data.
- Prior near-zero baselines do not produce absurd % (e.g. +123845%); UI shows `—` instead.
- Sample counts match the PRs included in the medians.
