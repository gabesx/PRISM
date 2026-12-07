# PR Cycle Time Stages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enrich GitHub PR sync with `first_review_at` and show a dashboard card with median Open → first review and First review → merge hours from real data, without absurd % deltas.

**Architecture:** At sync time, for each PR fetch reviews + PR/issue comments and store the earliest non-author timestamp on PR `metadata.first_review_at`. Dashboard `scmDashboard` computes stage medians vs prior period. UI card renders hours + safe % change.

**Tech Stack:** Next.js App Router, Vitest, existing GitHub SCM sync + performance dashboard.

## Global Constraints

- First review = earliest non-author review **or** issue/PR comment (case-insensitive login compare).
- No Prisma migration — only PR `metadata` JSON.
- Best-effort enrichment: API failures for one PR must not fail the whole sync (`first_review_at: null`).
- `%` change: return `null` (UI `—`) when prior median `< 0.1` or prior sample is 0; optionally cap absolute display at 999.
- Sample footer counts merged PRs **with** `first_review_at` only.
- GitLab enrichment out of scope for v1.
- Follow existing dashboard card styles (`DashboardCard`, slate/emerald/red utilities).

## File map

| File | Responsibility |
| --- | --- |
| `src/lib/scm/firstReviewAt.ts` | Pure: pick earliest non-author timestamp from review/comment rows |
| `src/lib/scm/firstReviewAt.test.ts` | Unit tests for first-review picker |
| `src/lib/scm/github.ts` | Call GitHub APIs per PR; write `first_review_at` into metadata |
| `src/lib/performance/scmDashboard.ts` | Compute `pr_cycle_time` stage medians + safe `%` |
| `src/lib/performance/scmDashboard.test.ts` | Tests for stage metrics and `%` guard |
| `src/components/performance/dashboard/types.ts` | Add `pr_cycle_time` to `ApiPayload` |
| `src/components/performance/dashboard/PrCycleTimeCard.tsx` | Card UI |
| `src/components/performance/GithubDashboardView.tsx` | Render card in Trends |

---

### Task 1: Pure first-review timestamp helper (TDD)

**Files:**
- Create: `src/lib/scm/firstReviewAt.ts`
- Create: `src/lib/scm/firstReviewAt.test.ts`

**Interfaces:**
- Produces:
  - `type ReviewTouch = { login: string | null | undefined; at: string | null | undefined }`
  - `earliestNonAuthorTouch(authorLogin: string | null | undefined, touches: ReviewTouch[]): string | null`
  - Normalize logins with trim + lowercase; ignore blank logins/timestamps; ignore invalid dates; return earliest ISO string as given (or the earliest parseable `at` string unchanged from input).

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from "vitest";
import { earliestNonAuthorTouch } from "@/lib/scm/firstReviewAt";

describe("earliestNonAuthorTouch", () => {
  it("returns earliest non-author timestamp", () => {
    expect(
      earliestNonAuthorTouch("alice", [
        { login: "alice", at: "2026-07-01T10:00:00Z" },
        { login: "bob", at: "2026-07-01T12:00:00Z" },
        { login: "carol", at: "2026-07-01T11:00:00Z" },
      ])
    ).toBe("2026-07-01T11:00:00Z");
  });

  it("is case-insensitive on login", () => {
    expect(
      earliestNonAuthorTouch("Alice", [{ login: "ALICE", at: "2026-07-01T10:00:00Z" }])
    ).toBeNull();
  });

  it("returns null when no valid non-author touches", () => {
    expect(earliestNonAuthorTouch("alice", [])).toBeNull();
    expect(
      earliestNonAuthorTouch("alice", [{ login: "bob", at: "not-a-date" }])
    ).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
npm test -- src/lib/scm/firstReviewAt.test.ts
```

Expected: FAIL (module missing).

- [ ] **Step 3: Implement `firstReviewAt.ts`**

```ts
export type ReviewTouch = {
  login: string | null | undefined;
  at: string | null | undefined;
};

function normLogin(v: string | null | undefined): string | null {
  const t = (v ?? "").trim().toLowerCase();
  return t || null;
}

export function earliestNonAuthorTouch(
  authorLogin: string | null | undefined,
  touches: ReviewTouch[]
): string | null {
  const author = normLogin(authorLogin);
  let best: { ms: number; raw: string } | null = null;
  for (const touch of touches) {
    const login = normLogin(touch.login);
    if (!login || (author && login === author)) continue;
    const raw = (touch.at ?? "").trim();
    if (!raw) continue;
    const ms = new Date(raw).getTime();
    if (Number.isNaN(ms)) continue;
    if (!best || ms < best.ms) best = { ms, raw };
  }
  return best?.raw ?? null;
}
```

- [ ] **Step 4: Run tests — expect PASS**

```bash
npm test -- src/lib/scm/firstReviewAt.test.ts
```

Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/scm/firstReviewAt.ts src/lib/scm/firstReviewAt.test.ts
git commit -m "Add helper to pick earliest non-author PR review touch."
```

---

### Task 2: Enrich GitHub PR sync with `first_review_at`

**Files:**
- Modify: `src/lib/scm/github.ts` (PR loop inside `fetchGithubActivityEvents`)

**Interfaces:**
- Consumes: `earliestNonAuthorTouch`, existing private `githubFetch(creds, path)`
- Produces: PR event `metadata` includes `first_review_at: string | null` in addition to `number`, `created_at`, `merged_at`

- [ ] **Step 1: Add async helper in `github.ts`**

Near other private helpers, add:

```ts
async function fetchFirstReviewAt(
  creds: GithubCreds,
  repoFullName: string,
  prNumber: number,
  authorLogin: string | null
): Promise<string | null> {
  const paths = [
    `/repos/${repoFullName}/pulls/${prNumber}/reviews?per_page=100`,
    `/repos/${repoFullName}/pulls/${prNumber}/comments?per_page=100`,
    `/repos/${repoFullName}/issues/${prNumber}/comments?per_page=100`,
  ];
  const touches: Array<{ login: string | null | undefined; at: string | null | undefined }> = [];
  for (const path of paths) {
    try {
      const res = await githubFetch(creds, path);
      if (!res.ok) continue;
      const rows = (await res.json()) as Array<{
        user?: { login?: string };
        submitted_at?: string;
        created_at?: string;
      }>;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        touches.push({
          login: row.user?.login,
          at: row.submitted_at ?? row.created_at ?? null,
        });
      }
    } catch {
      // best-effort: ignore this source
    }
  }
  const { earliestNonAuthorTouch } = await import("./firstReviewAt");
  return earliestNonAuthorTouch(authorLogin, touches);
}
```

Prefer a static import of `earliestNonAuthorTouch` at the top of the file instead of dynamic import.

- [ ] **Step 2: Call it from the PR loop**

Replace the PR `events.push` metadata block so that after `inRange` check:

```ts
const authorLogin = p.user?.login ?? null;
const firstReviewAt = await fetchFirstReviewAt(creds, repoName, p.number, authorLogin);
events.push({
  ...base,
  externalId: String(p.id),
  kind: "pr",
  state: p.merged_at ? "merged" : p.state ?? null,
  title: p.title ?? `PR #${p.number}`,
  url: p.html_url ?? null,
  authorEmail: null,
  authorName: authorLogin,
  authorHandle: authorLogin,
  occurredAt: at!,
  metadata: {
    number: p.number,
    created_at: p.created_at ?? null,
    merged_at: p.merged_at ?? null,
    first_review_at: firstReviewAt,
  },
});
```

Do not fail the outer sync if `fetchFirstReviewAt` throws — wrap so `first_review_at` becomes `null`.

- [ ] **Step 3: Smoke-check TypeScript**

```bash
npx tsc --noEmit -p tsconfig.json 2>&1 | head -40
```

Expected: no errors in `github.ts` / `firstReviewAt.ts` (ignore unrelated pre-existing errors if any).

- [ ] **Step 4: Commit**

```bash
git add src/lib/scm/github.ts
git commit -m "Enrich GitHub PR sync metadata with first_review_at."
```

---

### Task 3: Dashboard stage metrics + safe percent change (TDD)

**Files:**
- Modify: `src/lib/performance/scmDashboard.ts`
- Modify: `src/lib/performance/scmDashboard.test.ts`

**Interfaces:**
- Produces on `ScmDashboardPayload`:
  - `pr_cycle_time: { open_to_first_review_hours: number | null; open_to_first_review_previous: number | null; open_to_first_review_change_pct: number | null; first_review_to_merge_hours: number | null; first_review_to_merge_previous: number | null; first_review_to_merge_change_pct: number | null; sample_current: number; sample_previous: number }`
- Update `percentChange` (or a stage-specific helper) so prior `< 0.1` → `null` (in addition to prior `=== 0`).

- [ ] **Step 1: Extend failing tests in `scmDashboard.test.ts`**

Add cases:

```ts
it("computes PR cycle stage medians and hides tiny prior %", () => {
  const start = new Date("2026-07-01T00:00:00.000Z");
  const end = new Date("2026-07-27T23:59:59.999Z");
  const prev = previousPeriod(start, end);

  const rows: ScmDashboardRow[] = [
    row({
      kind: "pr",
      state: "merged",
      authorHandle: "emile",
      occurredAt: new Date("2026-07-10T18:00:00.000Z"),
      metadata: JSON.stringify({
        created_at: "2026-07-10T00:00:00.000Z",
        merged_at: "2026-07-10T18:00:00.000Z",
        first_review_at: "2026-07-10T06:00:00.000Z",
      }),
    }),
    row({
      kind: "pr",
      state: "merged",
      authorHandle: "emile",
      occurredAt: prev.start,
      metadata: JSON.stringify({
        created_at: prev.start.toISOString(),
        merged_at: new Date(prev.start.getTime() + 60_000).toISOString(),
        first_review_at: new Date(prev.start.getTime() + 30_000).toISOString(),
      }),
    }),
  ];

  const payload = buildScmDashboardPayload({
    rows,
    start,
    end,
    roster,
    division: null,
    personId: null,
    syncedAt: null,
  });

  expect(payload.pr_cycle_time.sample_current).toBe(1);
  expect(payload.pr_cycle_time.open_to_first_review_hours).toBe(6);
  expect(payload.pr_cycle_time.first_review_to_merge_hours).toBe(12);
  // prior stage medians are ~0.008h → change_pct must be null
  expect(payload.pr_cycle_time.open_to_first_review_change_pct).toBeNull();
  expect(payload.pr_cycle_time.first_review_to_merge_change_pct).toBeNull();
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
npm test -- src/lib/performance/scmDashboard.test.ts
```

Expected: FAIL (`pr_cycle_time` missing).

- [ ] **Step 3: Implement metrics in `scmDashboard.ts`**

1. Change `percentChange` to:

```ts
function percentChange(current: number, previous: number): number | null {
  if (previous === 0 || previous < 0.1) return current === 0 && previous === 0 ? 0 : null;
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  if (pct > 999) return 999;
  if (pct < -999) return -999;
  return pct;
}
```

Note: when `previous === 0` and `current === 0`, keep `0`; when `previous < 0.1` and not both zero, return `null`.

2. Add helper to extract stage hours from a merged PR row:

```ts
function stageHours(row: ScmDashboardRow): { openToReview: number; reviewToMerge: number } | null {
  const meta = parseMeta(row.metadata);
  const created = typeof meta.created_at === "string" ? new Date(meta.created_at) : null;
  const first = typeof meta.first_review_at === "string" ? new Date(meta.first_review_at) : null;
  const merged =
    typeof meta.merged_at === "string" ? new Date(meta.merged_at) : row.occurredAt;
  if (!created || !first || Number.isNaN(created.getTime()) || Number.isNaN(first.getTime())) return null;
  if (Number.isNaN(merged.getTime())) return null;
  const openToReview = (first.getTime() - created.getTime()) / (1000 * 60 * 60);
  const reviewToMerge = (merged.getTime() - first.getTime()) / (1000 * 60 * 60);
  if (openToReview < 0 || reviewToMerge < 0) return null;
  return { openToReview, reviewToMerge };
}
```

3. For current and prior windows, collect stage hours from filtered merged PRs (`kind` pr/mr, `state === "merged"`, `inRange(occurredAt, …)`), then:

```ts
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

const curOpen = currentStages.map((s) => s.openToReview);
const curReview = currentStages.map((s) => s.reviewToMerge);
const prevOpen = previousStages.map((s) => s.openToReview);
const prevReview = previousStages.map((s) => s.reviewToMerge);

const openCur = curOpen.length ? round1(median(curOpen)) : null;
const openPrev = prevOpen.length ? round1(median(prevOpen)) : null;
// same for review→merge

pr_cycle_time: {
  open_to_first_review_hours: openCur,
  open_to_first_review_previous: openPrev,
  open_to_first_review_change_pct:
    openCur == null || openPrev == null ? null : percentChange(openCur, openPrev),
  first_review_to_merge_hours: reviewCur,
  first_review_to_merge_previous: reviewPrev,
  first_review_to_merge_change_pct:
    reviewCur == null || reviewPrev == null ? null : percentChange(reviewCur, reviewPrev),
  sample_current: currentStages.length,
  sample_previous: previousStages.length,
}
```

Add `pr_cycle_time` to the returned payload object and to `ScmDashboardPayload` type.

- [ ] **Step 4: Run tests — expect PASS**

```bash
npm test -- src/lib/performance/scmDashboard.test.ts
```

Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/scmDashboard.ts src/lib/performance/scmDashboard.test.ts
git commit -m "Add PR cycle stage medians with safe percent deltas."
```

---

### Task 4: PR cycle time card UI + wire-up

**Files:**
- Create: `src/components/performance/dashboard/PrCycleTimeCard.tsx`
- Modify: `src/components/performance/dashboard/types.ts`
- Modify: `src/components/performance/GithubDashboardView.tsx`

**Interfaces:**
- Consumes: `ApiPayload["pr_cycle_time"]`
- Produces: card matching screenshot layout (two rows + footer)

- [ ] **Step 1: Extend `types.ts`**

```ts
export type PrCycleTime = {
  open_to_first_review_hours: number | null;
  open_to_first_review_previous: number | null;
  open_to_first_review_change_pct: number | null;
  first_review_to_merge_hours: number | null;
  first_review_to_merge_previous: number | null;
  first_review_to_merge_change_pct: number | null;
  sample_current: number;
  sample_previous: number;
};

// inside ApiPayload:
pr_cycle_time: PrCycleTime;
```

- [ ] **Step 2: Implement `PrCycleTimeCard.tsx`**

```tsx
"use client";

import { DashboardCard } from "./ui";
import type { PrCycleTime } from "./types";

function fmtHours(v: number | null): string {
  if (v == null) return "—";
  return `${v.toFixed(1)}h`;
}

function fmtPct(pct: number | null): { text: string; className: string } {
  if (pct == null) return { text: "—", className: "text-slate-400" };
  const up = pct > 0;
  // lower is better
  const bad = up;
  return {
    text: `${up ? "+" : ""}${pct}%`,
    className: pct === 0 ? "text-slate-500" : bad ? "text-red-600" : "text-emerald-600",
  };
}

function StageRow({
  label,
  hours,
  changePct,
}: {
  label: string;
  hours: number | null;
  changePct: number | null;
}) {
  const delta = fmtPct(changePct);
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <span className="text-sm text-slate-600">{label}</span>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-bold tabular-nums text-slate-900">{fmtHours(hours)}</span>
        <span className={`text-sm font-semibold tabular-nums ${delta.className}`}>{delta.text}</span>
      </div>
    </div>
  );
}

export function PrCycleTimeCard({ data }: { data: PrCycleTime | undefined }) {
  const d = data ?? {
    open_to_first_review_hours: null,
    open_to_first_review_previous: null,
    open_to_first_review_change_pct: null,
    first_review_to_merge_hours: null,
    first_review_to_merge_previous: null,
    first_review_to_merge_change_pct: null,
    sample_current: 0,
    sample_previous: 0,
  };

  return (
    <DashboardCard title="PR cycle time" subtitle="median, PRs merged this period">
      <div className="divide-y divide-slate-100">
        <StageRow
          label="Open → first review"
          hours={d.open_to_first_review_hours}
          changePct={d.open_to_first_review_change_pct}
        />
        <StageRow
          label="First review → merge"
          hours={d.first_review_to_merge_hours}
          changePct={d.first_review_to_merge_change_pct}
        />
      </div>
      <p className="mt-4 text-xs text-slate-500">
        <span className="font-medium text-slate-700">{d.sample_current}</span> PRs this period
        <span className="mx-1.5 text-slate-300">·</span>
        prior: <span className="font-medium text-slate-600">{d.sample_previous}</span>
      </p>
    </DashboardCard>
  );
}
```

- [ ] **Step 3: Mount in `GithubDashboardView.tsx`**

Import `PrCycleTimeCard`. In the Trends grid (e.g. replace or sit beside “Cycle time trend”), add a column:

```tsx
<div className="col-span-12 lg:col-span-6">
  {loading && !data ? <ChartSkeleton /> : <PrCycleTimeCard data={data?.pr_cycle_time} />}
</div>
```

Prefer placing it where the coarse cycle trend currently is, or as an additional card in that 2×2 grid if space allows — keep one clear PR cycle story (stage card is the primary).

- [ ] **Step 4: Lint**

```bash
npm run lint
```

Expected: clean for touched files.

- [ ] **Step 5: Commit**

```bash
git add src/components/performance/dashboard/PrCycleTimeCard.tsx src/components/performance/dashboard/types.ts src/components/performance/GithubDashboardView.tsx
git commit -m "Add PR cycle time stages card to performance dashboard."
```

---

### Task 5: Spec status

**Files:**
- Modify: `docs/superpowers/specs/2026-07-28-pr-cycle-time-stages-design.md`

- [ ] **Step 1: Set Status to `Implemented`**

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/specs/2026-07-28-pr-cycle-time-stages-design.md
git commit -m "Mark PR cycle time stages design implemented."
```

---

## Spec coverage check

| Spec requirement | Task |
| --- | --- |
| First review = earliest non-author review/comment | 1, 2 |
| `first_review_at` on PR metadata at sync | 2 |
| No Prisma migration | Global + 2 |
| Stage medians open→review / review→merge | 3 |
| Hide % when prior &lt; 0.1h | 3 |
| Sample = PRs with `first_review_at` | 3 |
| Dashboard card UI | 4 |
| Keep coarse `cycle_days` KPI | 3 (do not remove) |
| GitLab out of scope | Global |

## Placeholder scan

None intentional. Sync may be slower due to ~3 API calls per PR; acceptable for v1 per design note.
