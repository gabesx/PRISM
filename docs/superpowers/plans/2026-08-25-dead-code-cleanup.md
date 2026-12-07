# Dead Code Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove verified dead code (one unused component, six unused exports) left behind by superseded features, without touching anything still in production use.

**Architecture:** Each task deletes one self-contained piece of dead code — a whole file or a specific named export — after a final unreferenced-check immediately before removal, then confirms nothing broke by running the type-checker, linter, and full test suite before committing.

**Tech Stack:** Next.js 16 (App Router), TypeScript, Prisma/Postgres, Vitest, ESLint.

**Spec:** No separate spec document. This plan is driven directly by a three-way verified dead-code survey (components/lib exports, API routes, pages/nav) conducted immediately before writing this plan — see "Verified Findings" below in place of a spec.

## Status as of 2026-08-25 (merged to main)

**Done — everything the plan set out to do:**

- [x] All 5 tasks implemented and committed — one commit each, pure deletions (208 lines removed, 0 added to `src/`).
- [x] Every task reviewed by a fresh subagent (spec compliance + code quality) immediately after implementation — all 5 came back **Approved** on the first pass, zero fix rounds needed.
- [x] Final whole-branch review (opus, the most capable available model) — **Ready to merge: Yes.** Independently re-verified all 9 deleted symbols have zero remaining references anywhere in `src/`, confirmed zero scope creep outside `src/components`/`src/lib`, confirmed `tsc`/`eslint`/`vitest` all at the expected baseline.
- [x] **Merged to `main`** — [gabesx/performance#68](https://github.com/gabesx/performance/pull/68), merge commit `62adb34`.
- [x] Re-verified on `main` post-merge: `tsc --noEmit` clean, `vitest run` at the expected baseline (471/474; the 3 failures are the known pre-existing `loadTeamRowsCached.test.ts` flake, unrelated to this work).

**Related work also merged, found mid-verification (separate PR, not part of this plan's scope):** a pre-existing production bug — a 500 on the Team page, caused by a `Map` not surviving a Redis cache round-trip in `src/app/api/performance/route.ts`, nothing this plan's diff touched — was found live, fixed, and merged as [gabesx/performance#69](https://github.com/gabesx/performance/pull/69), merge commit `f7895c4`.

**Not done — optional polish only, nothing blocking, no further action planned:**

- [ ] `src/lib/scm/github.ts:301-302` — a cosmetic double blank line left behind by Task 2's deletion (the plan's own instruction to "leave the blank line before it" caused this on one side only; `eslint` doesn't flag it, no formatter is configured in this repo).
- [ ] `src/lib/performance/confluence.ts` — the decision to keep `buildConfluenceCql`/`aggregateConfluenceCounts` despite them being production-unused after this plan (deliberate, see Global Constraints below) is only documented in this plan doc, not in the file itself. A one-line comment above each would stop a future dead-code sweep from re-litigating the decision.

Both were called out by the final reviewer as explicitly non-blocking. Pick them up only if/when someone is already editing those files for another reason — not worth a dedicated pass.

## Global Constraints

- **Never delete on a hunch.** Every task's Step 1 is a fresh, whole-repo grep for the exact symbol. If it returns anything beyond the one declaration line named in that task, STOP — do not delete, report back instead.
- **No API routes and no pages qualified as dead** in the survey (40 routes and 17 pages checked, every one has a live caller or is a documented entry point). This plan only touches `src/components` and `src/lib`. Do not go looking for route/page deletions while executing this plan — that ground is already covered and came back clean.
- Every task must leave `npx tsc --noEmit`, `npx vitest run`, and `npx eslint <changed files>` clean before its commit.
- One commit per task. Do not batch tasks together.
- This is deletion-only work — there is no new behavior to test-drive. The "red/green" signal for each task is: full test suite passes unchanged before *and* after the deletion, and the type-checker has zero new errors. Steps are shaped around that instead of a failing-test-first cycle.
- **Explicitly out of scope, do not touch:** `buildConfluenceCql` and `aggregateConfluenceCounts` in `src/lib/performance/confluence.ts` also have zero production callers after Task 3, but each has its own passing unit test in `confluence.test.ts` and each is a small, pure, reusable utility (CQL query building, count aggregation) rather than an accidental leftover. Removing them would mean deleting working, tested code for marginal benefit. Leave them and their tests exactly as they are.

## Verified Findings (from the pre-plan survey)

Three parallel audits covered: (1) every non-test file under `src/components` and `src/lib`, checked via whole-word grep across all of `src/` plus checks for barrel re-exports, dynamic imports, and lookup tables; (2) all 40 API routes under `src/app/api`, checked against every client `fetch`/`Link`, `vercel.json` cron targets, and OAuth callback patterns; (3) all 17 pages under `src/app`, checked against `src/lib/nav.ts` and every `Link`/`router.push` in the codebase.

| Item | Type | File | Status |
|---|---|---|---|
| `EngineeringSectionPage` | Component (default export) | `src/components/performance/EngineeringSectionPage.tsx` | Fully dead — whole file unreferenced anywhere. Looks like a scaffold from the initial routes commit, superseded before any page wired it up. |
| `getSavedGithubToken` | Named export | `src/lib/scm/github.ts` | Dead — distinct singular sibling of the actually-used `getSavedGithubTokens` (plural). Not a typo in the search; a genuine unused leftover. |
| `fetchConfluenceActivityCounts` + its return type `ConfluenceActivityResult` | Named export + type | `src/lib/performance/confluence.ts` | Dead — superseded by the persisted `loadConfluenceActivityCounts`, which reads `confluence_page_activity` instead of live CQL. |
| `fetchConfluencePersonPageList` | Named export | `src/lib/performance/confluence.ts` | Dead — superseded by persisted `loadConfluencePersonPageList`. Its last production caller (`confluence-pages/route.ts`) was switched over earlier this same week. |
| `fetchConfluencePersonBuckets` | Named export | `src/lib/performance/confluence.ts` | Dead — superseded by persisted `loadConfluencePersonBuckets`. |
| `divisionFor` | Named export | `src/lib/performance/roster.ts` | Dead — declared, never called anywhere. |
| `readProjectDigestSendLog` | Named export | `src/lib/performance/projectDigest.ts` | Dead — declared, never called anywhere. |
| `readDigestSendLog` | Named export | `src/lib/performance/digest.ts` | Dead — declared, never called anywhere. |

**API routes:** 0 of 40 qualified as dead. **Pages:** 0 of 17 qualified as dead. Every route has a confirmed caller (UI `fetch`, Vercel cron, or OAuth callback) and every page is either in `nav.ts`, a documented public entry point (`/login`, `/`), or linked from at least one component (confirmed by reading the actual `Link`/`href` line, not just a path-string grep).

---

### Task 1: Delete the dead `EngineeringSectionPage` component

**Files:**
- Delete: `src/components/performance/EngineeringSectionPage.tsx`

**Interfaces:** None — this file has no consumers to update.

- [ ] **Step 1: Final verification — confirm zero references**

Run:
```bash
grep -rn "EngineeringSectionPage" src
```
Expected: exactly one line, `src/components/performance/EngineeringSectionPage.tsx:3:export default function EngineeringSectionPage({`. If anything else shows up, STOP.

- [ ] **Step 2: Delete the file**

```bash
rm src/components/performance/EngineeringSectionPage.tsx
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

- [ ] **Step 4: Full test suite**

Run: `npx vitest run`
Expected: same pass count as before this task (no test referenced this file, so the count is unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/components/performance/EngineeringSectionPage.tsx
git commit -m "Remove dead EngineeringSectionPage component (never wired to any route)"
```

---

### Task 2: Remove the dead `getSavedGithubToken` export from `github.ts`

**Files:**
- Modify: `src/lib/scm/github.ts:302-307`

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new. `getSavedGithubTokens` (plural, the real one, defined immediately below the deleted block) is untouched and keeps working exactly as before.

- [ ] **Step 1: Final verification — confirm zero references**

Run:
```bash
grep -rn "\bgetSavedGithubToken\b" src
```
Expected: exactly one line, `src/lib/scm/github.ts:302:export async function getSavedGithubToken(preferredMode?: string): Promise<string> {`. If anything else shows up (including a call site you haven't seen), STOP.

- [ ] **Step 2: Delete the function**

In `src/lib/scm/github.ts`, delete lines 302-307:

```ts
export async function getSavedGithubToken(preferredMode?: string): Promise<string> {
  const mode = (preferredMode ?? String((await getSetting<string>("github.auth_mode")) ?? "pat")).toLowerCase();
  const oauthToken = String((await getSetting<string>("github.oauth_access_token")) ?? "").trim();
  const patToken = String((await getSetting<string>("github.api_token")) ?? "").trim();
  return tokenOrder(mode, { oauthToken, patToken })[0] ?? "";
}
```

Leave the blank line before it and the `getSavedGithubTokens` (plural) function right after it untouched — you're removing exactly this one function, nothing around it.

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

- [ ] **Step 4: Full test suite**

Run: `npx vitest run`
Expected: same pass count as before (`github.test.ts` does not reference this function).

- [ ] **Step 5: Lint**

Run: `npx eslint src/lib/scm/github.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/lib/scm/github.ts
git commit -m "Remove dead getSavedGithubToken export (unused sibling of getSavedGithubTokens)"
```

---

### Task 3: Remove the three dead live-Confluence-fetch functions from `confluence.ts`

These three functions did live CQL searches against Atlassian on every call. All three were superseded when Confluence activity was persisted locally (`confluence_page_activity` table) — the equivalent `load*` functions in the same file now read Postgres instead. Removing them together because they're the same file, the same "superseded by persistence" story, and a reviewer would approve or reject all three as one unit.

**Files:**
- Modify: `src/lib/performance/confluence.ts` (three deletions: lines 178-211, 213-265, 290-369 — see exact ranges per step below; delete from the bottom of the file upward so earlier line numbers don't shift under you)

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new. `withBudget`, `searchAllPages`, `buildConfluenceCql`, `aggregateConfluenceCounts`, `CONFLUENCE_TOTAL_BUDGET_MS`, `CONFLUENCE_MAX_PAGES`, `CONFLUENCE_PAGE_SIZE`, and the `ConfluenceCountsByAccount`/`ConfluencePageItem`/`ConfluencePersonBuckets`/`ConfluencePersonPages` types are all still used elsewhere in this same file (by `syncConfluenceActivity`, `loadConfluenceActivityCounts`, `loadConfluencePersonPageList`, `loadConfluencePersonBuckets`) — do not touch any of those, only the three function bodies (and the one type below) named in this task.

- [ ] **Step 1: Final verification — confirm zero references for all three**

Run:
```bash
grep -rn "\bfetchConfluenceActivityCounts\b" src
grep -rn "\bfetchConfluencePersonPageList\b" src
grep -rn "\bfetchConfluencePersonBuckets\b" src
```
Expected: each command returns exactly one line — its own `export async function` declaration in `src/lib/performance/confluence.ts` (lines 194, 219, and 295 respectively, before any edits in this task). If any command returns a second line, STOP.

- [ ] **Step 2: Delete `fetchConfluencePersonBuckets` (bottom one first, so line numbers above it don't shift)**

Delete this block (starts with its docstring comment, ends at its closing brace, currently lines 290-369):

```ts
/**
 * Confluence pages created/updated per (account, time bucket). Reuses the single
 * created+updated scan (same cost as the team-view fetch), then buckets by each
 * page's date and author account. Scoped to `visibleAccountIds`; null = all.
 */
export async function fetchConfluencePersonBuckets(
  creds: AtlassianSiteCreds,
  startDate: string,
  endDate: string,
  granularity: Granularity,
  visibleAccountIds: Set<string> | null
): Promise<{
  byAccount: ConfluencePersonBuckets;
  pagesByAccount: ConfluencePersonPages;
  warning: string | null;
}> {
  const createdCql = buildConfluenceCql("created", startDate, endDate);
  const updatedCql = buildConfluenceCql("lastmodified", startDate, endDate);
  const [created, updated] = await withBudget(
    Promise.all([searchAllPages(creds, createdCql), searchAllPages(creds, updatedCql)]),
    CONFLUENCE_TOTAL_BUDGET_MS
  );

  const byAccount: ConfluencePersonBuckets = new Map();
  const ensure = (acc: string) => {
    let rec = byAccount.get(acc);
    if (!rec) {
      rec = { created: new Map(), updated: new Map() };
      byAccount.set(acc, rec);
    }
    return rec;
  };
  const add = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

  // Reuse the same scan to build the drill-down page lists (no extra fetch).
  const pagesByAccount: ConfluencePersonPages = new Map();
  const ensurePages = (acc: string) => {
    let rec = pagesByAccount.get(acc);
    if (!rec) {
      rec = { created: [], updated: [] };
      pagesByAccount.set(acc, rec);
    }
    return rec;
  };
  const pushPage = (list: ConfluencePageItem[], p: ConfluencePageHit, date: string) => {
    if (list.length >= CONFLUENCE_PAGES_PER_KIND_CAP) return;
    list.push({ id: p.id, title: p.title ?? "Untitled", webui: p.webui ?? null, date });
  };

  const seenC = new Set<string>();
  for (const p of created.hits) {
    if (!p.id || seenC.has(p.id) || !p.createdDate || !p.creatorAccountId) continue;
    seenC.add(p.id);
    if (visibleAccountIds && !visibleAccountIds.has(p.creatorAccountId)) continue;
    add(ensure(p.creatorAccountId).created, bucketStart(new Date(p.createdDate), granularity));
    pushPage(ensurePages(p.creatorAccountId).created, p, p.createdDate);
  }
  const seenU = new Set<string>();
  for (const p of updated.hits) {
    if (!p.id || seenU.has(p.id) || !p.updatedWhen || !p.lastUpdaterAccountId) continue;
    seenU.add(p.id);
    if (visibleAccountIds && !visibleAccountIds.has(p.lastUpdaterAccountId)) continue;
    add(ensure(p.lastUpdaterAccountId).updated, bucketStart(new Date(p.updatedWhen), granularity));
    pushPage(ensurePages(p.lastUpdaterAccountId).updated, p, p.updatedWhen);
  }

  // Most recent first within each list.
  for (const rec of pagesByAccount.values()) {
    const byDateDesc = (a: ConfluencePageItem, b: ConfluencePageItem) =>
      (a.date ?? "") < (b.date ?? "") ? 1 : (a.date ?? "") > (b.date ?? "") ? -1 : 0;
    rec.created.sort(byDateDesc);
    rec.updated.sort(byDateDesc);
  }

  const warning =
    created.truncated || updated.truncated
      ? `Confluence results truncated after ${CONFLUENCE_MAX_PAGES * CONFLUENCE_PAGE_SIZE} pages per query.`
      : null;
  return { byAccount, pagesByAccount, warning };
}
```

Leave the `// --- Persisted snapshot sync (egress audit follow-up) ---` comment and everything after it (the blank line right after the deleted block's closing `}` stays a single blank line).

- [ ] **Step 3: Delete `fetchConfluencePersonPageList`**

Delete this block (starts with its docstring, currently lines 213-265):

```ts
/**
 * The pages a single account created / last-updated in [startDate, endDate],
 * mirroring `aggregateConfluenceCounts` (dedupe by id; created→creator,
 * updated→last updater) so the list matches the dashboard's Created/Updated
 * counts. Returns full page URLs, most recent first.
 */
export async function fetchConfluencePersonPageList(
  creds: AtlassianSiteCreds,
  startDate: string,
  endDate: string,
  accountId: string
): Promise<{ created: ConfluencePageItem[]; updated: ConfluencePageItem[]; warning: string | null }> {
  const createdCql = buildConfluenceCql("created", startDate, endDate);
  const updatedCql = buildConfluenceCql("lastmodified", startDate, endDate);
  const [created, updated] = await withBudget(
    Promise.all([searchAllPages(creds, createdCql), searchAllPages(creds, updatedCql)]),
    CONFLUENCE_TOTAL_BUDGET_MS
  );

  const toItem = (p: ConfluencePageHit, date: string | null): ConfluencePageItem => ({
    id: p.id,
    title: p.title ?? "Untitled",
    webui: p.webui ? `${creds.url}/wiki${p.webui}` : null,
    date,
  });
  const byDateDesc = (a: ConfluencePageItem, b: ConfluencePageItem) =>
    (a.date ?? "") < (b.date ?? "") ? 1 : (a.date ?? "") > (b.date ?? "") ? -1 : 0;

  const seenC = new Set<string>();
  const createdItems: ConfluencePageItem[] = [];
  for (const p of created.hits) {
    if (!p.id || seenC.has(p.id) || p.creatorAccountId !== accountId) continue;
    seenC.add(p.id);
    createdItems.push(toItem(p, p.createdDate ?? null));
  }
  const seenU = new Set<string>();
  const updatedItems: ConfluencePageItem[] = [];
  for (const p of updated.hits) {
    if (!p.id || seenU.has(p.id) || p.lastUpdaterAccountId !== accountId) continue;
    seenU.add(p.id);
    updatedItems.push(toItem(p, p.updatedWhen ?? null));
  }

  const warning =
    created.truncated || updated.truncated
      ? `Confluence results truncated after ${CONFLUENCE_MAX_PAGES * CONFLUENCE_PAGE_SIZE} pages per query.`
      : null;
  return {
    created: createdItems.sort(byDateDesc),
    updated: updatedItems.sort(byDateDesc),
    warning,
  };
}
```

Leave the `// --- Time-bucketed trend (one scan per query, bucketed by page date) ---` comment and the type declarations right after it (`ConfluencePersonBuckets`, `ConfluencePageItem`, `ConfluencePersonPages`, `CONFLUENCE_PAGES_PER_KIND_CAP`) — those are all still used by `fetchConfluencePersonBuckets`'s replacement and other code. Do not delete any of them.

- [ ] **Step 4: Delete `fetchConfluenceActivityCounts` and its now-orphaned `ConfluenceActivityResult` type**

Delete this block (currently lines 178-211 — the type declaration plus the function, with the `withBudget` helper comment and function definition in between left untouched):

```ts
export type ConfluenceActivityResult = {
  counts: ConfluenceCountsByAccount;
  warning: string | null;
};
```

and, further down in the same original block:

```ts
export async function fetchConfluenceActivityCounts(
  creds: AtlassianSiteCreds,
  startDate: string,
  endDate: string
): Promise<ConfluenceActivityResult> {
  const createdCql = buildConfluenceCql("created", startDate, endDate);
  const updatedCql = buildConfluenceCql("lastmodified", startDate, endDate);
  const [created, updated] = await withBudget(
    Promise.all([searchAllPages(creds, createdCql), searchAllPages(creds, updatedCql)]),
    CONFLUENCE_TOTAL_BUDGET_MS
  );
  const counts = aggregateConfluenceCounts(created.hits, updated.hits);
  const warning =
    created.truncated || updated.truncated
      ? `Confluence results truncated after ${CONFLUENCE_MAX_PAGES * CONFLUENCE_PAGE_SIZE} pages per query.`
      : null;
  return { counts, warning };
}
```

Leave the `/** Whole-fetch budget so Confluence pagination can never eat the route's 120s. */`, `export const CONFLUENCE_TOTAL_BUDGET_MS = 45_000;`, and the `withBudget` function definition between these two deleted pieces completely untouched — they're still used elsewhere in this file (verified in Step 1 of this task's write-up; see the plan's Global Constraints).

- [ ] **Step 5: Verify the four still-needed helpers/types survived untouched**

Run:
```bash
grep -n "export function withBudget\|^function withBudget\|export const CONFLUENCE_TOTAL_BUDGET_MS\|export function buildConfluenceCql\|export function aggregateConfluenceCounts" src/lib/performance/confluence.ts
```
Expected: all four still present (exact match count may differ slightly from before this task, but each name must still appear at least once as a declaration).

- [ ] **Step 6: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0. (This is the step that will catch it if you accidentally deleted something Step 5's grep missed.)

- [ ] **Step 7: Full test suite**

Run: `npx vitest run`
Expected: same pass count as before this task — `confluence.test.ts` tests `buildConfluenceCql` and `aggregateConfluenceCounts` directly (both untouched by this task) and does not reference any of the three deleted functions.

- [ ] **Step 8: Lint**

Run: `npx eslint src/lib/performance/confluence.ts`
Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add src/lib/performance/confluence.ts
git commit -m "Remove dead live-CQL Confluence functions, superseded by persisted reads"
```

---

### Task 4: Remove the dead `divisionFor` export from `roster.ts`

**Files:**
- Modify: `src/lib/performance/roster.ts:80-83`

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new.

- [ ] **Step 1: Final verification — confirm zero references**

Run:
```bash
grep -rn "\bdivisionFor\b" src
```
Expected: exactly one line, `src/lib/performance/roster.ts:81:export function divisionFor(ctx: RosterContext, ju: JiraUserLite): string | null {`. If anything else shows up, STOP.

- [ ] **Step 2: Delete the function and its doc comment**

In `src/lib/performance/roster.ts`, delete lines 80-83:

```ts
/** Resolved division for a jira user: roster mapping first, stored role as fallback. */
export function divisionFor(ctx: RosterContext, ju: JiraUserLite): string | null {
  return ctx.divisionOf.get(ju.id) ?? ju.role;
}
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

- [ ] **Step 4: Full test suite**

Run: `npx vitest run`
Expected: same pass count as before.

- [ ] **Step 5: Lint**

Run: `npx eslint src/lib/performance/roster.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/lib/performance/roster.ts
git commit -m "Remove dead divisionFor export (declared, never called)"
```

---

### Task 5: Remove the dead send-log readers from `projectDigest.ts` and `digest.ts`

Same pattern in two sibling digest features (project-status digest vs. weekly KPI/awareness digest) — grouping them into one task since they're mechanically identical, equally low-risk, and a reviewer would judge them as one unit.

**Files:**
- Modify: `src/lib/performance/projectDigest.ts:340-343`
- Modify: `src/lib/performance/digest.ts:473-476`

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new. `recordSend` (which writes the log these functions would have read) and `DigestSendLog` (the type) are both untouched and used elsewhere in each file.

- [ ] **Step 1: Final verification — confirm zero references for both**

Run:
```bash
grep -rn "\breadProjectDigestSendLog\b" src
grep -rn "\breadDigestSendLog\b" src
```
Expected: each returns exactly one line — its own `export async function` declaration (`src/lib/performance/projectDigest.ts:340` and `src/lib/performance/digest.ts:473`). If either returns a second line, STOP.

- [ ] **Step 2: Delete `readProjectDigestSendLog`**

In `src/lib/performance/projectDigest.ts`, delete lines 340-343:

```ts
export async function readProjectDigestSendLog(): Promise<DigestSendLog | null> {
  const raw = await getSetting<DigestSendLog | null>(PROJECT_DIGEST_LAST_SEND_KEY);
  return raw && typeof raw === "object" && typeof raw.at === "string" ? raw : null;
}
```

Leave `recordSend` (right above it) and the `sendProjectStatusNow` function (right below it) untouched.

- [ ] **Step 3: Delete `readDigestSendLog`**

In `src/lib/performance/digest.ts`, delete lines 473-476:

```ts
export async function readDigestSendLog(): Promise<DigestSendLog | null> {
  const raw = await getSetting<DigestSendLog | null>(DIGEST_LAST_SEND_KEY);
  return raw && typeof raw === "object" && typeof raw.at === "string" ? raw : null;
}
```

Leave the function above it (ends with the `divisionOf: roster.divisionOf,\n});`) and `recordSend` (right below it) untouched.

- [ ] **Step 4: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

- [ ] **Step 5: Full test suite**

Run: `npx vitest run`
Expected: same pass count as before — `digest.test.ts` and `projectDigest.test.ts` do not reference either deleted function.

- [ ] **Step 6: Lint**

Run: `npx eslint src/lib/performance/projectDigest.ts src/lib/performance/digest.ts`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/lib/performance/projectDigest.ts src/lib/performance/digest.ts
git commit -m "Remove dead readProjectDigestSendLog and readDigestSendLog exports"
```

---

## Self-Review

**1. Survey coverage:** Every item in the "Verified Findings" table has exactly one task (Task 3 covers three related findings as one reviewable unit, matching the file-structure guidance to group by theme rather than split mechanically). No finding was dropped silently.

**2. Placeholder scan:** Every deletion step above shows the exact, real code being removed — no "TBD"/"similar to Task N"/handwaved steps. Every verification step names the exact grep command and exact expected output.

**3. Type consistency:** No task's deletion changes a signature or type that any other task (or any live code) depends on — confirmed per-task via the "Interfaces: Produces: nothing new" note, and cross-checked in Task 3 specifically (the one task touching multiple related pieces) that the four shared helpers/types survive.

**4. Scope discipline:** `buildConfluenceCql` and `aggregateConfluenceCounts` came back as production-unused in the same survey that found Task 3's three functions, but are explicitly excluded (see Global Constraints) because they carry their own passing tests and are reusable pure utilities — not accidental leftovers. No task in this plan touches them or their tests.

No gaps found. Plan is ready to execute.
