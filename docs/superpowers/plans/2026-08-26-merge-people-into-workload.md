# Merge People into Workload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fold the `/performance/people` roster directory (name, role, level, tribe, squad, GitHub link) into the `/performance/workload` capacity table as extra columns, then delete the standalone People page and redirect its URL to Workload.

**Architecture:** `/performance/workload`'s people list already comes from `buildTeamRows()`, which already computes `role`/`level`/`tribe` per person (`src/lib/performance/team.ts`) — the workload API route just wasn't forwarding those fields, or the roster's GitHub login, to the client. Add those four fields to the `WorkloadPerson` type and to the API response, then add matching columns plus a name/role/tribe/GitHub search box and a "without GitHub" toggle (mirroring `PeopleTable.tsx`'s UX) to `WorkloadView.tsx`'s people table. Finally, turn `/performance/people`'s page into a `redirect()` to `/performance/workload`, delete the now-unused `PeopleTable` component, and drop the separate "People" nav entry.

**Tech Stack:** Next.js App Router (custom fork — see `AGENTS.md`, check `node_modules/next/dist/docs/` before touching routing conventions), TypeScript, Prisma, Vitest (`node` environment, `src/**/*.test.ts` only — no component-test setup exists, so UI changes are verified manually via the dev server, not with unit tests).

**Spec:** This plan's spec is the merge decision itself, recorded here: fold People's role/level/tribe/GitHub columns into Workload's existing people table (not a tabs-based combination), then redirect `/performance/people` (307) to `/performance/workload` and remove the separate nav entry. `/performance/people/[id]` (the per-person detail page) is unaffected and stays exactly where it is — only the list page at the bare `/performance/people` route is in scope.

## Global Constraints

- Only `/performance/people` (the list page) is removed. `/performance/people/[id]` and its API route (`src/app/api/performance/people/[id]/route.ts`) are untouched.
- Workload's people list is **activity-scoped**: `buildTeamRows()` omits anyone with zero issue activity in the selected date range (`src/lib/performance/team.ts:233`, `// zero-activity users are omitted (§3.2)`). The old People page showed the *entire* visible roster regardless of activity. This is an accepted, known behavior change of the merge — call it out in the merged table's footer copy so it isn't a silent surprise.
- Role/level/tribe/GitHub are **factual directory fields, not evaluative** — they must be visible to every actor who can load the page (not gated behind `isAdmin`), matching how the old People page showed them to everyone and how `buildTeamRows` already treats `role`/`level`/`tribe` as non-admin-only row fields (`src/lib/performance/team.ts` — only `kpi_state`, `utilization_status`, `utilization_ratio`, `velocity`, `estimation_classification`, `score` are admin-only).
- Any change to the shape of `WorkloadPerson`/`peopleFull` cached by the workload API route requires bumping the `cached()` logical-key version (currently `performance:workload_v3:...` in `src/app/api/performance/workload/route.ts:78`) so a running deploy never reads a pre-change cache entry as the new shape — this is the same rule the `_v2` → `_v3` bump already followed there.
- Follow existing formatting/lint conventions; run `npx eslint` and `npx tsc --noEmit` before each commit if unsure.

---

### Task 1: Carry role, level, tribe, and GitHub login through the Workload API

**Files:**
- Modify: `src/lib/performance/workload.ts:13-29` (`WorkloadPerson` type)
- Modify: `src/app/api/performance/workload/route.ts:78` (cache key version), `src/app/api/performance/workload/route.ts:121-133` (`peopleFull` mapping)
- Test: `src/app/api/performance/workload/route.test.ts` (new file)

**Interfaces:**
- Consumes: `TeamRow.role`, `TeamRow.level`, `TeamRow.tribe` (already produced by `buildTeamRows`, `src/lib/performance/team.ts:19-54`); `RosterContext.githubLoginOf: Map<number, string>` (`src/lib/performance/roster.ts:23`); test fixtures `testCfg`, `testJiraUser`, `testRoster`, `testRow`, `testUser` from `src/lib/performance/test-fixtures.ts`; `createPrismaMock` from `src/test/harness.ts` (not needed here since `loadActorContext` is mocked directly, but keep the import style consistent with the sibling test below if you end up needing it).
- Produces: `WorkloadPerson` now includes `role: string | null`, `level: string | null`, `tribe: string | null`, `githubLogin: string | null` — Task 2's client `Person` type and table columns consume these exact field names and types.

- [ ] **Step 1: Write the failing test for the new response fields**

Create `src/app/api/performance/workload/route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testRoster, testRow, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/settings", () => ({
  getSetting: async () => 3,
  getCacheVersion: async () => 1,
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

const buildTeamRows = vi.fn();
vi.mock("@/lib/performance/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/team")>()),
  buildTeamRows: (...args: unknown[]) => buildTeamRows(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", jiraAccountId: "acc-alice", squad: "Checkout" });

function actorWithScope(visibleIds: number[] | null): ActorContext {
  return {
    // TTL 0 keeps `cached` out of the way — each test sees a real build.
    cfg: testCfg({ cacheMinutesTeam: 0 }),
    jiraUsers: [ALICE],
    roster: testRoster({ 1: "Backend" }, { githubLoginOf: new Map([[1, "alice-gh"]]) }),
    visibleIds,
  };
}

const call = (range = "start_date=2026-07-06") =>
  GET(new NextRequest(`http://localhost/api/performance/workload?${range}`));

beforeEach(() => {
  loadIssuesCached.mockReset();
  buildTeamRows.mockReset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWithScope(null);

  loadIssuesCached.mockResolvedValue({
    value: { issues: [], mode: "jira_table_history", latestCreatedDate: "2026-07-07" },
    refreshed: false,
    version: 1,
  });

  buildTeamRows.mockReturnValue([
    testRow({
      user_id: 1,
      name: "Alice",
      role: "Backend",
      level: "Senior",
      tribe: "Platform",
      squad: "Checkout",
    }),
  ]);
});

describe("GET /api/performance/workload — people directory fields", () => {
  it("carries role, level, tribe, and GitHub login on each person", async () => {
    const body = await (await call()).json();
    expect(body.people).toHaveLength(1);
    expect(body.people[0]).toMatchObject({
      userId: 1,
      role: "Backend",
      level: "Senior",
      tribe: "Platform",
      githubLogin: "alice-gh",
    });
  });

  it("nulls the GitHub login when the roster has no mapping for that person", async () => {
    actorContext = actorWithScope(null);
    actorContext.roster.githubLoginOf.delete(1);
    const body = await (await call()).json();
    expect(body.people[0].githubLogin).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/app/api/performance/workload/route.test.ts`
Expected: FAIL — `body.people[0]` does not have `role`/`level`/`tribe`/`githubLogin` keys (the `toMatchObject` assertion fails because those keys are `undefined`).

- [ ] **Step 3: Extend the `WorkloadPerson` type**

In `src/lib/performance/workload.ts`, replace the `WorkloadPerson` type at lines 13-29:

```ts
export type WorkloadPerson = {
  userId: number;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  githubLogin: string | null;
  squad: string;
  primaryProject: string | null;
  utilizationStatus:
    | "UNDER_UTILIZED"
    | "AS_EXPECTED"
    | "OVER_UTILIZED"
    | "UNKNOWN"
    | null;
  utilizationRatio: number | null;
  expectedPoints: number;
  completedPoint: number;
  wipIssues: number;
  wipSp: number;
};
```

- [ ] **Step 4: Populate the new fields in the API route and bump the cache version**

In `src/app/api/performance/workload/route.ts`, update the comment and cache key at line 78:

```ts
    // Unfiltered matrix inputs + people are cached (no visibility scope in the
    // key — a person's own rows never change with who's viewing, only which
    // of them a given actor may see, so up to 30 differently-scoped actors
    // now share one build instead of rebuilding it per scope, mirroring the
    // team route's fix). Squad/project locks and the visibility scope both
    // apply *after* the cache read. The `_v2` namespace guards against
    // reading a pre-`completedMatrix` build shape from a cache entry that
    // outlived a deploy. `_v3` guarded the raw-`matrixIssues` shape change.
    // `_v4` guards this deploy's shape change: `peopleFull` now also carries
    // role/level/tribe/githubLogin, so a `_v3` entry must miss rather than be
    // read as if it had those fields.
    const logicalKey = `performance:workload_v4:${startDate}:${endDate ?? ""}`;
```

Then update the `peopleFull` mapping at lines 121-133:

```ts
        const peopleFull: PersonWithProjects[] = rows.map((r) => ({
          userId: r.user_id,
          name: r.name,
          role: r.role,
          level: r.level,
          tribe: r.tribe,
          githubLogin: roster.githubLoginOf.get(r.user_id) ?? null,
          squad: label(r.squad),
          primaryProject: r.primary_project_key,
          utilizationStatus: r.utilization_status,
          utilizationRatio: r.utilization_ratio,
          expectedPoints: r.expected_points,
          completedPoint: r.completed_point,
          wipIssues: r.in_progress_task,
          wipSp: r.in_progress_point,
          issueProjects: [...(projectsByUser.get(r.user_id) ?? [])],
        }));
```

No other line needs to change: the final `people: WorkloadPerson[] = lockedPeople.map(({ issueProjects, ...rest }) => ...)` at line 223 already spreads `...rest`, so the new fields pass through to the client untouched, and they are not added to any admin-only stripping list (role/level/tribe/GitHub stay visible to every actor, per the Global Constraints above).

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/app/api/performance/workload/route.test.ts`
Expected: PASS

- [ ] **Step 6: Run the full test suite to check for regressions**

Run: `npx vitest run`
Expected: PASS (in particular `src/lib/performance/workload.test.ts` and `src/lib/performance/buildTeamRows.test.ts`, which don't construct `WorkloadPerson` objects directly and so are unaffected by the type change)

- [ ] **Step 7: Commit**

```bash
git add src/lib/performance/workload.ts src/app/api/performance/workload/route.ts src/app/api/performance/workload/route.test.ts
git commit -m "feat: carry role, level, tribe, and GitHub login through the Workload API"
```

---

### Task 2: Add role, level, tribe, and GitHub columns + search/filter to Workload's people table

**Files:**
- Modify: `src/components/performance/WorkloadView.tsx:12-23` (client `Person` type), `src/components/performance/WorkloadView.tsx:694-774` (the "People" section)

**Interfaces:**
- Consumes: `WorkloadPerson` shape produced by Task 1 (`userId`, `name`, `role`, `level`, `tribe`, `githubLogin`, `squad`, `primaryProject`, `utilizationStatus`, `utilizationRatio`, `expectedPoints`, `completedPoint`, `wipIssues`, `wipSp`) via the existing `/api/performance/workload` fetch in `WorkloadView.tsx:236`.
- Produces: no new exports — this is the page's own rendering; nothing downstream depends on it.

There is no unit-test harness for React components in this repo (`vitest.config.ts` only includes `src/**/*.test.ts`, and no `@testing-library/react` dependency exists) — this task is verified by running the dev server and checking the rendered page, not by an automated test.

- [ ] **Step 1: Extend the client-side `Person` type**

In `src/components/performance/WorkloadView.tsx`, replace the `Person` type at lines 12-23:

```ts
type Person = {
  userId: number;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  githubLogin: string | null;
  squad: string;
  primaryProject: string | null;
  utilizationStatus: UtilStatus;
  utilizationRatio: number | null;
  expectedPoints: number;
  completedPoint: number;
  wipIssues: number;
  wipSp: number;
};
```

- [ ] **Step 2: Add search and "without GitHub" filter state**

In `WorkloadView.tsx`, near the other `useState` declarations (after `const [sort, setSort] = useState(...)` around line 163), add:

```ts
  const [query, setQuery] = useState("");
  const [unmappedOnly, setUnmappedOnly] = useState(false);
```

- [ ] **Step 3: Compute the unmapped count and filter the bucket rows by search/unmapped**

Directly below the existing `bucketRows` `useMemo` (around line 278-283), add a new derived list and reroute `sortedRows` to read from it:

```ts
  const unmappedCount = useMemo(() => people.filter((p) => !p.githubLogin).length, [people]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bucketRows.filter((p) => {
      if (unmappedOnly && p.githubLogin) return false;
      if (!q) return true;
      return [p.name, p.role, p.level, p.tribe, p.squad, p.primaryProject, p.githubLogin]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [bucketRows, query, unmappedOnly]);
```

Then in the `sortedRows` `useMemo` (currently at lines 294-322), change every reference to `bucketRows` to `filteredRows`:

```ts
  const sortedRows = useMemo(() => {
    const valueOf = (p: Person, col: SortCol): number | string => {
      switch (col) {
        case "squad":
          return p.squad.toLowerCase();
        case "primaryProject":
          return (p.primaryProject ?? "").toLowerCase();
        case "util":
          return p.utilizationRatio ?? -Infinity;
        case "done":
          return p.completedPoint;
        case "wipIssues":
          return p.wipIssues;
        case "wipSp":
          return p.wipSp;
        default:
          return p.name.toLowerCase();
      }
    };
    return [...filteredRows].sort((a, b) => {
      const av = valueOf(a, sort.col);
      const bv = valueOf(b, sort.col);
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [filteredRows, sort]);
```

- [ ] **Step 4: Add the search box, unmapped toggle, and count to the People section header**

Replace the People section header block (currently lines 696-717):

```tsx
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-5 pb-3">
              <h2 className="font-semibold text-slate-900">People</h2>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, role, tribe, squad, GitHub…"
                  className="w-56 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
                {unmappedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setUnmappedOnly((v) => !v)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      unmappedOnly
                        ? "border-amber-400 bg-amber-50 text-amber-800"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {unmappedCount} without GitHub
                  </button>
                )}
                <span className="text-xs text-slate-500">
                  {sortedRows.length === bucketRows.length
                    ? `${bucketRows.length} people`
                    : `${sortedRows.length} of ${bucketRows.length}`}
                </span>
                <div className="flex items-center gap-1.5">
                  {([
                    ["all", "All"],
                    ...(isAdmin ? ([["over", "Over"], ["under", "Under"]] as const) : []),
                    ["wip", "High WIP"],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setBucket(key as Bucket)}
                      className={`rounded-full border px-3 py-1 text-sm ${
                        bucket === key
                          ? "border-indigo-500 bg-indigo-50 text-indigo-700 font-medium"
                          : "border-slate-200 text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
```

- [ ] **Step 5: Add Role, Level, Tribe, and GitHub columns to the table header**

Replace the table header row (currently lines 722-730):

```tsx
                    <tr className="border-b border-slate-100">
                      {sortableTh("name", "Person", "left", "px-4")}
                      <th className="px-3 py-2 text-left font-semibold">Role</th>
                      <th className="px-3 py-2 text-left font-semibold">Level</th>
                      <th className="px-3 py-2 text-left font-semibold">Tribe</th>
                      {sortableTh("squad", "Squad", "left")}
                      <th className="px-3 py-2 text-left font-semibold">GitHub</th>
                      {sortableTh("primaryProject", "Primary project", "left")}
                      {isAdmin && sortableTh("util", "Util %", "right")}
                      {sortableTh("done", "Done / expected SP", "right")}
                      {sortableTh("wipIssues", "WIP issues", "right")}
                      {sortableTh("wipSp", "WIP SP", "right")}
                    </tr>
```

- [ ] **Step 6: Add the corresponding cells to each row, and gate the table on `sortedRows` instead of `bucketRows`**

Change the table's guard condition (currently `{bucketRows.length > 0 ? (` at line 718) to `{sortedRows.length > 0 ? (`.

Replace the row-rendering block (currently lines 740-760):

```tsx
                      return (
                        <tr key={p.userId} className={`border-b border-slate-50 hover:bg-slate-50/60 ${tone}`}>
                          <td className="px-4 py-2.5">
                            <Link href={`/performance/people/${p.userId}`} className="font-medium text-slate-900 hover:text-indigo-600">
                              {p.name}
                            </Link>
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{p.role ?? "—"}</td>
                          <td className="px-3 py-2.5 text-slate-500">{p.level ?? "—"}</td>
                          <td className="px-3 py-2.5 text-slate-500">{p.tribe ?? "—"}</td>
                          <td className="px-3 py-2.5 text-slate-500">{p.squad}</td>
                          <td className="px-3 py-2.5">
                            {p.githubLogin ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                                @{p.githubLogin}
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700"
                                title="No GitHub login linked — PRs, commits, and reviews cannot be attributed to this person."
                              >
                                Not linked
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{p.primaryProject ?? "—"}</td>
                          {isAdmin && (
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                              {p.utilizationRatio == null ? "—" : `${Math.round(p.utilizationRatio * 100)}%`}
                            </td>
                          )}
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                            {p.completedPoint} / {p.expectedPoints}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{p.wipIssues}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{p.wipSp}</td>
                        </tr>
                      );
```

(This sits inside the existing `{sortedRows.map((p) => { const tone = ...; ... })}` block — only the returned `<tr>` contents change; leave the `tone` computation above it as-is.)

- [ ] **Step 7: Update the footer copy to disclose the activity-period scope**

Replace the closing paragraph (currently lines 770-773):

```tsx
            <p className="px-6 py-3 text-xs text-slate-400">
              Primary project is the person’s most common Jira project. The WIP grid above uses every
              issue’s project key, so shared-project work doesn’t disappear. Role, level, and tribe come
              from Settings → Team roster; GitHub reflects the linked login there. Only people with Jira
              activity in the selected period appear in this table — widen the date range above to find
              someone who isn’t showing up.
            </p>
```

- [ ] **Step 8: Run the existing test suite to check for regressions**

Run: `npx vitest run`
Expected: PASS (no test in this repo exercises `WorkloadView.tsx` directly, so this only re-confirms Task 1's route test and every other suite are still green)

- [ ] **Step 9: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 10: Manually verify in the browser**

Start the dev server (`npm run dev` or the project's existing `Workload` launch config), sign in, and open `/performance/workload`:
- Confirm the People table now shows Role, Level, Tribe, and GitHub columns with real data.
- Type into the search box and confirm rows filter by name/role/tribe/squad/GitHub.
- If any row lacks a GitHub login, click the "N without GitHub" pill and confirm it isolates those rows; click it again to clear.
- Confirm the "Squad"/"Primary project" sort buttons still work, and that a locked cell (from clicking the WIP grid) still narrows the people table correctly.
- Confirm the footer note about activity-scoped people is visible.

- [ ] **Step 11: Commit**

```bash
git add src/components/performance/WorkloadView.tsx
git commit -m "feat: add role, level, tribe, and GitHub columns with search/filter to Workload's people table"
```

---

### Task 3: Retire the standalone People page

**Files:**
- Modify: `src/app/(authenticated)/performance/people/page.tsx` (replace body with a redirect)
- Delete: `src/components/performance/PeopleTable.tsx`
- Modify: `src/lib/nav.ts:37-45` (drop the "People" nav item)
- Modify: `src/lib/nav.test.ts` (add a regression test asserting the item is gone)
- Modify: `src/components/performance/PersonPerformanceView.tsx:701-706` (repoint the back-link)

**Interfaces:**
- Consumes: Task 2's completed Workload people table (this task sends users there).
- Produces: nothing consumed by later tasks — this is the final cutover.

- [ ] **Step 1: Write the failing nav test**

In `src/lib/nav.test.ts`, add a third test inside the existing `describe("buildNav", ...)` block (after the "User access" test, following the same not-present assertion style already used there):

```ts
  it("no longer lists a standalone People item", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "engineering");

    expect(engineering?.items.some((item) => item.href === "/performance/people")).toBe(false);
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: FAIL — `buildNav`'s engineering items still include `{ label: "People", href: "/performance/people", ... }`.

- [ ] **Step 3: Remove the "People" nav entry**

In `src/lib/nav.ts`, remove line 43 from the `engineeringItems.push(...)` call (lines 38-44):

```ts
  if (canViewEngineeringSections(role)) {
    engineeringItems.push(
      { label: "Dashboard", href: "/performance/dashboard", hint: "SCM metrics (PRs, commits)" },
      { label: "Workload", href: "/performance/workload", hint: "Capacity by squad & project" },
      { label: "Events", href: "/performance/events", hint: "GitHub activity per person" },
      { label: "Trends", href: "/performance/trends", hint: "Performance trend section" }
    );
  }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: PASS

- [ ] **Step 5: Turn the People list page into a redirect**

Replace the entire contents of `src/app/(authenticated)/performance/people/page.tsx`:

```tsx
import { redirect } from "next/navigation";

export default function PerformancePeoplePage() {
  redirect("/performance/workload");
}
```

The parent `(authenticated)` layout (`src/app/(authenticated)/layout.tsx`) already redirects unauthenticated visitors to `/login` and blocks anyone without `access_performance`, and `/performance/workload`'s own page component already gates on `canViewEngineeringSections` — so this redirect needs no auth logic of its own; it just hands off.

- [ ] **Step 6: Delete the now-unused `PeopleTable` component**

```bash
rm src/components/performance/PeopleTable.tsx
```

(Confirmed in exploration: `PeopleTable` was only imported by the page just replaced in Step 5 — `grep -rn "PeopleTable" src` shows no other references.)

- [ ] **Step 7: Repoint the back-link in the person detail page**

In `src/components/performance/PersonPerformanceView.tsx`, replace lines 701-706:

```tsx
      <Link
        href="/performance/workload"
        className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700"
      >
        ← Back to Workload
      </Link>
```

- [ ] **Step 8: Run the full test suite**

Run: `npx vitest run`
Expected: PASS. In particular, `src/lib/safeRedirect.test.ts` needs no changes — it only asserts on `/performance/people/42` (the still-live `[id]` detail route), never on the bare `/performance/people` list route.

- [ ] **Step 9: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 10: Manually verify in the browser**

With the dev server running:
- Visit `/performance/people` directly and confirm it 307-redirects to `/performance/workload`.
- Open the nav menu and confirm only one Engineering entry now covers this ("Workload"), with no separate "People" item.
- From `/performance/workload`, click into a person's detail page (`/performance/people/{id}`) and confirm the "← Back to Workload" link returns to `/performance/workload`, not a 404.
- Confirm `/performance/people/{id}`'s in-page person switcher (the name dropdown) still works — it pushes to other `/performance/people/{id}` detail routes, which are unaffected by this change.

- [ ] **Step 11: Commit**

```bash
git add src/app/\(authenticated\)/performance/people/page.tsx src/components/performance/PersonPerformanceView.tsx src/lib/nav.ts src/lib/nav.test.ts
git rm src/components/performance/PeopleTable.tsx
git commit -m "feat: retire standalone People page, redirect to Workload"
```
