# Confluence Activity Metrics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Confluence Created / Updated columns to the Performance Team Breakdown table, date-scoped via live CQL using existing Atlassian credentials.

**Architecture:** New `src/lib/performance/confluence.ts` fetches two paginated CQL searches on `/api/performance` cache miss when `confluence.enabled` is true, aggregates distinct pages by Atlassian `accountId`, and merges onto existing `TeamRow`s via `jiraAccountId`. No Prisma tables. Settings toggle + Test Confluence mirror the Jira connection pattern. UI adds a Confluence column group when the API returns the fields.

**Tech Stack:** Next.js App Router, Vitest, existing `jiraFetch`-style Basic auth against `{site}/wiki/rest/api/...`, performance read-through cache.

## Global Constraints

- Updated = last-touched in range (current last updater + `lastmodified` in range), not every edit.
- All spaces the API token can see; pages only (`type = page`).
- Identity match: `accountId` ↔ `jira_users.jiraAccountId` only.
- Attach counts only to existing Team Breakdown rows (Jira throughput ≥ 1); no Confluence-only rows.
- Confluence failures are non-fatal: Jira rows still return; counts `0`; `meta.confluence_warning` set.
- Columns omitted from API/UI when `confluence.enabled` is false.
- Columns are not admin-only.
- No new Postgres tables / migrations.
- Prefer batched CQL (not one request per user); hard pagination caps.
- Follow existing slate/emerald utility UI patterns in `TeamDashboard` / `GeneralSettingsForm`.

## File map

| File | Responsibility |
| --- | --- |
| `src/lib/performance/confluence.ts` | Atlassian site creds for Confluence, CQL search, attribute counts, merge onto rows, test connection |
| `src/lib/performance/confluence.test.ts` | Unit tests for attribution, merge, CQL date bounds, truncation warning |
| `src/lib/performance/team.ts` | Add `confluence_created` / `confluence_updated` to `TeamRow` (default 0 in `buildTeamRows`) |
| `src/lib/performance/test-fixtures.ts` | Default the new TeamRow fields in `testRow` |
| `src/lib/settings.ts` | Default `confluence.enabled: false` |
| `src/app/api/settings/confluence/test/route.ts` | POST test Confluence connection |
| `src/components/GeneralSettingsForm.tsx` | Toggle + Test Confluence button |
| `src/app/api/performance/route.ts` | Fetch/merge Confluence on cache rebuild; strip fields when disabled; expose warning |
| `src/components/performance/TeamDashboard.tsx` | Confluence Created / Updated columns + Updated tooltip |
| `README.md` | One short note under Jira/Atlassian about enabling Confluence metrics |

---

### Task 1: TeamRow fields + pure attribution helpers (TDD)

**Files:**
- Modify: `src/lib/performance/team.ts` (`TeamRow`, `buildTeamRows`)
- Modify: `src/lib/performance/test-fixtures.ts` (`testRow`)
- Create: `src/lib/performance/confluence.ts` (pure helpers only in this task)
- Create: `src/lib/performance/confluence.test.ts`

**Interfaces:**
- Produces:
  - `TeamRow.confluence_created: number`
  - `TeamRow.confluence_updated: number`
  - `type ConfluencePageHit = { id: string; creatorAccountId: string | null; lastUpdaterAccountId: string | null }`
  - `type ConfluenceCountsByAccount = Map<string, { created: number; updated: number }>`
  - `aggregateConfluenceCounts(createdPages: ConfluencePageHit[], updatedPages: ConfluencePageHit[]): ConfluenceCountsByAccount`
  - `attachConfluenceCounts(rows: TeamRow[], counts: ConfluenceCountsByAccount): TeamRow[]`
  - `buildConfluenceCql(kind: "created" | "lastmodified", startDate: string, endDate: string): string`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/performance/confluence.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  aggregateConfluenceCounts,
  attachConfluenceCounts,
  buildConfluenceCql,
  type ConfluencePageHit,
} from "@/lib/performance/confluence";
import { testRow } from "@/lib/performance/test-fixtures";

describe("buildConfluenceCql", () => {
  it("builds created and lastmodified range queries for pages", () => {
    expect(buildConfluenceCql("created", "2026-01-01", "2026-01-31")).toBe(
      'type = page AND created >= "2026-01-01" AND created <= "2026-01-31"'
    );
    expect(buildConfluenceCql("lastmodified", "2026-01-01", "2026-01-31")).toBe(
      'type = page AND lastmodified >= "2026-01-01" AND lastmodified <= "2026-01-31"'
    );
  });
});

describe("aggregateConfluenceCounts", () => {
  it("counts distinct pages per creator and last updater", () => {
    const created: ConfluencePageHit[] = [
      { id: "1", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-a" },
      { id: "2", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" },
      { id: "3", creatorAccountId: null, lastUpdaterAccountId: null },
    ];
    const updated: ConfluencePageHit[] = [
      { id: "10", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" },
      { id: "11", creatorAccountId: "acc-b", lastUpdaterAccountId: "acc-b" },
      { id: "10", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" }, // dup id ignored
    ];
    const map = aggregateConfluenceCounts(created, updated);
    expect(map.get("acc-a")).toEqual({ created: 2, updated: 0 });
    expect(map.get("acc-b")).toEqual({ created: 0, updated: 2 });
  });
});

describe("attachConfluenceCounts", () => {
  it("merges by display_id (jira account id) and defaults missing to 0", () => {
    const rows = [
      testRow({ user_id: 1, display_id: "acc-a", name: "Alice" }),
      testRow({ user_id: 2, display_id: "acc-z", name: "Zoe" }),
      testRow({ user_id: 3, display_id: null, name: "NoId" }),
    ];
    const counts = new Map([
      ["acc-a", { created: 3, updated: 5 }],
      ["acc-orphan", { created: 9, updated: 9 }],
    ]);
    const out = attachConfluenceCounts(rows, counts);
    expect(out[0]).toMatchObject({ confluence_created: 3, confluence_updated: 5 });
    expect(out[1]).toMatchObject({ confluence_created: 0, confluence_updated: 0 });
    expect(out[2]).toMatchObject({ confluence_created: 0, confluence_updated: 0 });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/lib/performance/confluence.test.ts`

Expected: FAIL (module / exports missing).

- [ ] **Step 3: Extend TeamRow + testRow defaults**

In `src/lib/performance/team.ts`, add to `TeamRow`:

```ts
  confluence_created: number;
  confluence_updated: number;
```

In `buildTeamRows`, when pushing each row, set:

```ts
      confluence_created: 0,
      confluence_updated: 0,
```

In `src/lib/performance/test-fixtures.ts` `testRow`, add:

```ts
    confluence_created: 0,
    confluence_updated: 0,
```

- [ ] **Step 4: Implement pure helpers in confluence.ts**

Create `src/lib/performance/confluence.ts` with:

```ts
import type { TeamRow } from "./team";

export type ConfluencePageHit = {
  id: string;
  creatorAccountId: string | null;
  lastUpdaterAccountId: string | null;
};

export type ConfluenceCountsByAccount = Map<string, { created: number; updated: number }>;

export function buildConfluenceCql(
  kind: "created" | "lastmodified",
  startDate: string,
  endDate: string
): string {
  return `type = page AND ${kind} >= "${startDate}" AND ${kind} <= "${endDate}"`;
}

function bump(map: ConfluenceCountsByAccount, accountId: string, field: "created" | "updated") {
  const cur = map.get(accountId) ?? { created: 0, updated: 0 };
  cur[field] += 1;
  map.set(accountId, cur);
}

export function aggregateConfluenceCounts(
  createdPages: ConfluencePageHit[],
  updatedPages: ConfluencePageHit[]
): ConfluenceCountsByAccount {
  const map: ConfluenceCountsByAccount = new Map();
  const seenCreated = new Set<string>();
  for (const p of createdPages) {
    if (!p.id || seenCreated.has(p.id)) continue;
    seenCreated.add(p.id);
    if (p.creatorAccountId) bump(map, p.creatorAccountId, "created");
  }
  const seenUpdated = new Set<string>();
  for (const p of updatedPages) {
    if (!p.id || seenUpdated.has(p.id)) continue;
    seenUpdated.add(p.id);
    if (p.lastUpdaterAccountId) bump(map, p.lastUpdaterAccountId, "updated");
  }
  return map;
}

export function attachConfluenceCounts(
  rows: TeamRow[],
  counts: ConfluenceCountsByAccount
): TeamRow[] {
  return rows.map((r) => {
    const c = r.display_id ? counts.get(r.display_id) : undefined;
    return {
      ...r,
      confluence_created: c?.created ?? 0,
      confluence_updated: c?.updated ?? 0,
    };
  });
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- src/lib/performance/confluence.test.ts`

Expected: PASS. Also run `npm test -- src/lib/performance/team.test.ts` to ensure TeamRow fixture changes did not break rollup tests.

- [ ] **Step 6: Commit**

```bash
git add src/lib/performance/confluence.ts src/lib/performance/confluence.test.ts \
  src/lib/performance/team.ts src/lib/performance/test-fixtures.ts
git commit -m "Add Confluence count attribution helpers for team rows."
```

---

### Task 2: Confluence REST client (search + test)

**Files:**
- Modify: `src/lib/performance/confluence.ts`
- Modify: `src/lib/performance/confluence.test.ts`

**Interfaces:**
- Consumes: `buildConfluenceCql`, `aggregateConfluenceCounts`, `ConfluencePageHit`
- Produces:
  - `type AtlassianSiteCreds = { url: string; email: string; token: string }`
  - `getAtlassianSiteCreds(): Promise<AtlassianSiteCreds | null>` — reads `jira.url` / `jira.username` / `jira.api_token` (does **not** require `jira.enabled`)
  - `isConfluenceEnabled(): Promise<boolean>` — `confluence.enabled`
  - `testConfluenceConnection(creds: AtlassianSiteCreds): Promise<string>`
  - `type ConfluenceActivityResult = { counts: ConfluenceCountsByAccount; warning: string | null }`
  - `fetchConfluenceActivityCounts(creds: AtlassianSiteCreds, startDate: string, endDate: string): Promise<ConfluenceActivityResult>`
  - Constants: `CONFLUENCE_PAGE_SIZE = 50`, `CONFLUENCE_MAX_PAGES = 40` (hard cap 2000 results per CQL)

- [ ] **Step 1: Write failing tests for response parsing + truncation**

Add to `confluence.test.ts` (export a small pure parser used by the client):

```ts
import { parseConfluenceSearchPage, type ConfluenceSearchJson } from "@/lib/performance/confluence";

describe("parseConfluenceSearchPage", () => {
  it("extracts id, creator, and last updater account ids from expand payloads", () => {
    const json: ConfluenceSearchJson = {
      results: [
        {
          id: "111",
          history: {
            createdBy: { accountId: "acc-create" },
            lastUpdated: { by: { accountId: "acc-update" } },
          },
          version: { by: { accountId: "acc-version" } },
        },
      ],
      size: 1,
      limit: 50,
      start: 0,
    };
    const hits = parseConfluenceSearchPage(json);
    expect(hits).toEqual([
      {
        id: "111",
        creatorAccountId: "acc-create",
        // prefer version.by, fall back to history.lastUpdated.by
        lastUpdaterAccountId: "acc-version",
      },
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/lib/performance/confluence.test.ts`

Expected: FAIL on missing `parseConfluenceSearchPage`.

- [ ] **Step 3: Implement client + parser**

Append to `src/lib/performance/confluence.ts`:

```ts
import { getSetting } from "@/lib/settings";
import type { JiraCreds } from "./jira";
import { jiraFetch } from "./jira";

export type AtlassianSiteCreds = JiraCreds;

export const CONFLUENCE_PAGE_SIZE = 50;
export const CONFLUENCE_MAX_PAGES = 40;

export async function isConfluenceEnabled(): Promise<boolean> {
  return Boolean(await getSetting<boolean>("confluence.enabled"));
}

/** Site URL + email + token from Jira settings keys; ignores jira.enabled. */
export async function getAtlassianSiteCreds(): Promise<AtlassianSiteCreds | null> {
  const url = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");
  const email = String((await getSetting<string>("jira.username")) ?? "").trim();
  const token = String((await getSetting<string>("jira.api_token")) ?? "").trim();
  if (!url || !email || !token) return null;
  return { url, email, token };
}

export async function testConfluenceConnection(creds: AtlassianSiteCreds): Promise<string> {
  const res = await jiraFetch(creds, "/wiki/rest/api/user/current");
  if (!res.ok) throw new Error(`Confluence responded ${res.status}`);
  const me = await res.json();
  return me.displayName ?? me.publicName ?? me.accountId ?? "connected";
}

export type ConfluenceSearchJson = {
  results?: Array<{
    id?: string;
    history?: {
      createdBy?: { accountId?: string };
      lastUpdated?: { by?: { accountId?: string } };
    };
    version?: { by?: { accountId?: string } };
  }>;
  size?: number;
  limit?: number;
  start?: number;
};

export function parseConfluenceSearchPage(json: ConfluenceSearchJson): ConfluencePageHit[] {
  const out: ConfluencePageHit[] = [];
  for (const r of json.results ?? []) {
    if (!r.id) continue;
    const creatorAccountId = r.history?.createdBy?.accountId ?? null;
    const lastUpdaterAccountId =
      r.version?.by?.accountId ?? r.history?.lastUpdated?.by?.accountId ?? null;
    out.push({ id: r.id, creatorAccountId, lastUpdaterAccountId });
  }
  return out;
}

async function searchAllPages(
  creds: AtlassianSiteCreds,
  cql: string
): Promise<{ hits: ConfluencePageHit[]; truncated: boolean }> {
  const hits: ConfluencePageHit[] = [];
  let truncated = false;
  for (let page = 0; page < CONFLUENCE_MAX_PAGES; page++) {
    const start = page * CONFLUENCE_PAGE_SIZE;
    const qs = new URLSearchParams({
      cql,
      limit: String(CONFLUENCE_PAGE_SIZE),
      start: String(start),
      expand: "history.createdBy,history.lastUpdated,version",
    });
    const res = await jiraFetch(creds, `/wiki/rest/api/content/search?${qs}`);
    if (!res.ok) throw new Error(`Confluence search failed (${res.status})`);
    const json = (await res.json()) as ConfluenceSearchJson;
    const batch = parseConfluenceSearchPage(json);
    hits.push(...batch);
    if (batch.length < CONFLUENCE_PAGE_SIZE) return { hits, truncated };
  }
  truncated = true;
  return { hits, truncated };
}

export async function fetchConfluenceActivityCounts(
  creds: AtlassianSiteCreds,
  startDate: string,
  endDate: string
): Promise<ConfluenceActivityResult> {
  const createdCql = buildConfluenceCql("created", startDate, endDate);
  const updatedCql = buildConfluenceCql("lastmodified", startDate, endDate);
  const [created, updated] = await Promise.all([
    searchAllPages(creds, createdCql),
    searchAllPages(creds, updatedCql),
  ]);
  const counts = aggregateConfluenceCounts(created.hits, updated.hits);
  const warning =
    created.truncated || updated.truncated
      ? `Confluence results truncated after ${CONFLUENCE_MAX_PAGES * CONFLUENCE_PAGE_SIZE} pages per query.`
      : null;
  return { counts, warning };
}

export type ConfluenceActivityResult = {
  counts: ConfluenceCountsByAccount;
  warning: string | null;
};
```

Note: `jiraFetch` already prefixes `creds.url` and sets Basic auth — Confluence paths must start with `/wiki/...`.

- [ ] **Step 4: Run tests**

Run: `npm test -- src/lib/performance/confluence.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/confluence.ts src/lib/performance/confluence.test.ts
git commit -m "Add Confluence CQL client for team activity counts."
```

---

### Task 3: Settings — enable toggle + Test Confluence

**Files:**
- Modify: `src/lib/settings.ts` (`SETTING_DEFAULTS`)
- Create: `src/app/api/settings/confluence/test/route.ts`
- Modify: `src/components/GeneralSettingsForm.tsx`
- Modify: `README.md` (short note)

**Interfaces:**
- Produces: setting key `confluence.enabled` (boolean, default `false`)
- Produces: `POST /api/settings/confluence/test` (same body shape as Jira test: `url`, `username`, `token`)

- [ ] **Step 1: Add default setting**

In `src/lib/settings.ts` `SETTING_DEFAULTS`, after `"jira.enabled": false,` add:

```ts
  "confluence.enabled": false,
```

- [ ] **Step 2: Create test route**

Create `src/app/api/settings/confluence/test/route.ts` mirroring `src/app/api/settings/jira/test/route.ts`, calling `testConfluenceConnection` instead of `testJiraConnection`. Success message: `Connected to Confluence as ${who}.`

- [ ] **Step 3: Wire General settings UI**

In `GeneralSettingsForm.tsx`:

1. In the **"Jira connection"** group fields, after `jira.org_id`, add:

```ts
      {
        key: "confluence.enabled",
        label: "Show Confluence activity on Team Breakdown",
        type: "boolean",
        hint: "Uses the same Atlassian site URL, email, and API token. Counts pages created / last-updated in the selected date range.",
      },
```

2. Add state `testingConfluence` / `confluenceTestStatus` parallel to the Jira test state.
3. Add `handleTestConfluenceConnection` posting to `/api/settings/confluence/test` with the same url/username/token fields from the form.
4. Under the Jira connection group actions, add a second button **"Test Confluence"** (keep existing **"Test connection"** for Jira).

- [ ] **Step 4: README note**

In `README.md` under "Configuring Jira" (or "Pulling real data"), add 2–3 sentences: enable **Show Confluence activity on Team Breakdown**, ensure the API token can read Confluence, use **Test Confluence**.

- [ ] **Step 5: Manual smoke (optional if no live token)**

If credentials exist locally: open Settings → General, enable the toggle, click Test Confluence. Expected: success message with display name, or a clear 502 error.

- [ ] **Step 6: Commit**

```bash
git add src/lib/settings.ts src/app/api/settings/confluence/test/route.ts \
  src/components/GeneralSettingsForm.tsx README.md
git commit -m "Add Confluence enable setting and connection test."
```

---

### Task 4: Wire Confluence into `/api/performance`

**Files:**
- Modify: `src/app/api/performance/route.ts`

**Interfaces:**
- Consumes: `isConfluenceEnabled`, `getAtlassianSiteCreds`, `fetchConfluenceActivityCounts`, `attachConfluenceCounts`
- Produces: rows may include `confluence_*`; `meta.confluence_enabled: boolean`; `meta.confluence_warning: string | null`

- [ ] **Step 1: Extend the cached rebuild**

Inside the `cached(...)` builder in `src/app/api/performance/route.ts`, after `buildTeamRows`:

```ts
        let rows = buildTeamRows({
          cfg,
          allIssues: issues,
          jiraUsers: candidates,
          expectedPoints: expected,
          divisionOf: roster.divisionOf,
        });

        let confluenceWarning: string | null = null;
        const confluenceOn = await isConfluenceEnabled();
        if (confluenceOn) {
          const siteCreds = await getAtlassianSiteCreds();
          if (!siteCreds) {
            confluenceWarning = "Confluence is enabled but Atlassian credentials are incomplete.";
          } else {
            try {
              const resolvedEndForCql = endDate ?? todayStr();
              const activity = await fetchConfluenceActivityCounts(
                siteCreds,
                startDate,
                resolvedEndForCql
              );
              rows = attachConfluenceCounts(rows, activity.counts);
              confluenceWarning = activity.warning;
            } catch (err) {
              console.warn("Confluence activity fetch failed:", err);
              confluenceWarning = `Confluence unavailable: ${(err as Error).message}`;
              rows = attachConfluenceCounts(rows, new Map());
            }
          }
        }

        return {
          rows,
          mode,
          latestCreatedDate,
          issuesInPeriod: issues.length,
          confluenceEnabled: confluenceOn,
          confluenceWarning,
        };
```

Import `todayStr` is already used later in the file — ensure the cached closure can call it (already imported at top).

- [ ] **Step 2: Strip fields when disabled + expose meta**

After building `dataRows` (admin strip), if `!build.confluenceEnabled`, delete `confluence_created` and `confluence_updated` from each row copy:

```ts
    const dataRows = pageRows.map((r) => {
      const copy: Record<string, unknown> = isAdmin ? { ...r } : { ...r };
      if (!isAdmin) {
        for (const key of ADMIN_ONLY_ROW_KEYS) delete copy[key];
      }
      if (!build.confluenceEnabled) {
        delete copy.confluence_created;
        delete copy.confluence_updated;
      }
      return copy;
    });
```

In `meta`, add:

```ts
        confluence_enabled: build.confluenceEnabled,
        confluence_warning: build.confluenceEnabled ? build.confluenceWarning : null,
```

- [ ] **Step 3: Typecheck / lint the route**

Run: `npx tsc --noEmit` (or project’s usual check). Fix any type errors from the expanded cache payload.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/performance/route.ts
git commit -m "Attach Confluence activity counts on team performance rebuild."
```

---

### Task 5: Team Breakdown UI columns

**Files:**
- Modify: `src/components/performance/TeamDashboard.tsx`

**Interfaces:**
- Consumes: optional `confluence_created` / `confluence_updated` on each row; `meta.confluence_enabled` / `meta.confluence_warning`

- [ ] **Step 1: Extend local types**

On `Row`:

```ts
  confluence_created?: number;
  confluence_updated?: number;
```

On `ApiResponse.meta`:

```ts
    confluence_enabled?: boolean;
    confluence_warning?: string | null;
```

- [ ] **Step 2: Detect whether to show columns**

After a successful fetch, derive:

```ts
const showConfluence =
  Boolean(meta?.confluence_enabled) ||
  rows.some((r) => r.confluence_created != null || r.confluence_updated != null);
```

Prefer `meta.confluence_enabled` when present.

- [ ] **Step 3: Render warning banner (if any)**

Near the Team Breakdown table (above the table), when `meta.confluence_warning` is set, show a small amber text line with the warning.

- [ ] **Step 4: Add table headers and cells**

In the first header row, after Quality (or before Carry-ov.), add:

```tsx
{showConfluence && (
  <th
    colSpan={2}
    className="px-3 py-2 text-center font-semibold bg-violet-50 text-violet-800"
    title="Confluence pages in the selected date range. Updated = pages whose latest edit in range was by this person."
  >
    Confluence
  </th>
)}
```

In the second header row:

```tsx
{showConfluence && (
  <>
    <th className="px-3 py-1.5 text-right font-semibold bg-violet-50">Created</th>
    <th
      className="px-3 py-1.5 text-right font-semibold bg-violet-50"
      title="Pages last updated in this range by this person (current last updater)."
    >
      Updated
    </th>
  </>
)}
```

In each body row:

```tsx
{showConfluence && (
  <>
    <td className="px-3 py-2.5 text-right bg-violet-50/40 text-slate-600">
      {r.confluence_created ?? 0}
    </td>
    <td className="px-3 py-2.5 text-right bg-violet-50/40 text-slate-600">
      {r.confluence_updated ?? 0}
    </td>
  </>
)}
```

Keep violet tint light / consistent with existing colored groups (slate/amber/blue/emerald/pink) — if violet feels off vs project norms, use `bg-indigo-50` instead (matches existing indigo link hover).

- [ ] **Step 5: Manual UI check**

Run: `npm run dev`, open `/performance` with Confluence disabled → no columns. Enable setting, refresh with `refresh=true` or wait for cache → columns appear and change with date filter.

- [ ] **Step 6: Commit**

```bash
git add src/components/performance/TeamDashboard.tsx
git commit -m "Show Confluence Created and Updated in Team Breakdown."
```

---

### Task 6: Final verification

**Files:**
- None required unless fixes surface

- [ ] **Step 1: Run full unit suite**

Run: `npm test`

Expected: all pass.

- [ ] **Step 2: Spec checklist**

Confirm against `docs/superpowers/specs/2026-07-29-confluence-activity-metrics-design.md`:

- [ ] Created / Updated definitions (last-touched)
- [ ] Date filter respected
- [ ] Batched CQL + caps
- [ ] accountId matching
- [ ] Omit columns when disabled
- [ ] Non-fatal Confluence errors + warning
- [ ] No Confluence-only rows
- [ ] Test Confluence in Settings

- [ ] **Step 3: Commit any leftover fixes** (only if needed)

```bash
git add -A
git commit -m "Fix Confluence activity metrics edge cases from verification."
```

---

## Spec coverage (self-review)

| Spec item | Task |
| --- | --- |
| Feasible live CQL Created/Updated | 2, 4 |
| Last-touched Updated definition | 1, 2, 5 tooltip |
| All spaces / pages only | 2 CQL |
| Reuse Atlassian creds + `confluence.enabled` | 2, 3 |
| Test Confluence | 3 |
| TeamRow fields + API merge | 1, 4 |
| Omit when disabled | 4, 5 |
| `meta.confluence_warning` | 4, 5 |
| Edge cases (distinct pages, deleted invisible, accountId) | 1 aggregate + 2 client |
| Performance: batched + cache + caps | 2, 4 |
| UI columns + date filter | 5 |
| No Prisma | honored |

## Placeholder / consistency check

- Field names consistent: `confluence_created`, `confluence_updated`, `confluence.enabled`, `meta.confluence_warning`, `meta.confluence_enabled`.
- Creds helper does not depend on `jira.enabled`.
- `display_id` is the TeamRow field holding `jiraAccountId` (already set in `buildTeamRows`).
