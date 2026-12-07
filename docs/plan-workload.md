# Workload Page Implementation Plan

> **Superseded deployment notes (2026-12-03).** Production moved from Vercel + hosted Supabase to the self-hosted Docker stack on 2026-10-28. Any Vercel or Supabase step below (deploy via Vercel, `vercel env`, Vercel cron, Supabase pooler) is historical. For current procedures see `docs/ops/runbook.md`.

> **Status: Shipped.** `/performance/workload` is live — `workload.ts` + `workload.test.ts`,
> `api/performance/workload/route.ts`, `WorkloadView.tsx`, the page, and the nav hint below
> all exist per this file map. Checkboxes below are historical record, not a live task list.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `/performance/workload` stub with a Jira capacity board: people over/under load, sliced by roster **squad** and issue **project key**, with AND dropdowns and a squad × project WIP grid.

**Architecture:** Same Jira issue set and §6 classification as Team Performance. Squad is roster (`jira_users.squad` after `applyRosterProfile`). Project is **each issue’s** `projectKey`, not only `TeamRow.primary_project_key`. Build a pure matrix + person list in `src/lib/performance/workload.ts`; serve `GET /api/performance/workload`; render `WorkloadView` like `TeamDashboard`. GitHub stays off this page.

**Tech Stack:** Next.js App Router, existing `/api/performance` load path (`loadIssues`, `buildTeamRows`, `cached`), Vitest, existing slate/emerald/indigo utilities. No new runtime dependencies. Charts: reuse `Charts.tsx` primitives or the same inline SVG pattern.

**Canvas (visual spec):** [Workload page design](/Users/emile/.cursor/projects/Users-emile-Allofresh-performance/canvases/workload-page-design.canvas.tsx)

That file is a Cursor canvas beside chat (not in git). Treat it as the layout source of truth: dropdowns, grid, stats, people table, “needs a conversation” list.

## Global Constraints

- **Source:** Jira issues only (live JQL / history / DB — same `loadIssues` as Team Performance). No GitHub PRs, reviews, or stale PRs.
- **Squad filter:** roster squad on the assignee. Empty/null squad → `"Unassigned"`.
- **Project filter:** `NormIssue.projectKey`. Empty/null → `"Unassigned"`.
- **AND locks:** `squad` and `project` query params independently optional; both set → intersection. `all` / omitted = no lock on that axis.
- **Utilization / expected SP:** per person (working days), admin-only (§2.3). Never compute “expected SP for a Jira project.”
- **WIP grid cells:** sum of `effectiveSP` for issues with `classifyStatus === "in_progress"` whose assignee is in that squad and whose `projectKey` matches the column. Include 0 cells so a lock is visible.
- **People in a project lock:** anyone with **at least one in-range issue** on that project (not only primary project).
- **Access:** page + API require `canViewEngineeringSections` (admin / manager / supervisor). Also `access_performance` like other APIs.
- **Dates:** `defaultStartDate` (semester) + end = today, same as `/performance`. Sync start/end/squad/project to the URL.
- **Visibility:** `repairStaleIdsScope` + `resolveVisibleIds` on every read.
- **Cache:** new key shape `performance:workload:{scope}:{start}:{end}` (unfiltered matrix). Apply squad/project filters **after** cache so toggling dropdowns does not rebuild Jira. Version bump already happens on roster/settings/backfill.
- **No new npm packages.** Use `npx prisma migrate deploy` never `migrate reset`. No schema change in v1.

## File map

| File | Responsibility |
| --- | --- |
| `src/lib/performance/workload.ts` | Pure: `buildWipMatrix`, `filterWorkload`, person/project option lists |
| `src/lib/performance/workload.test.ts` | Matrix + AND filter tests |
| `src/app/api/performance/workload/route.ts` | GET: issues + team rows → payload |
| `src/components/performance/WorkloadView.tsx` | Client UI matching the canvas |
| `src/app/(authenticated)/performance/workload/page.tsx` | Auth, semester default, render view |
| `src/lib/nav.ts` | Hint copy only (`Capacity by squad & project`) |

Do **not** extend `rollupBy` to `primary_project_key` for the grid — that would drop shared-project work. Project bars may still use issue-level aggregates from `workload.ts`.

---

### Task 1: Pure WIP matrix + AND filters

**Files:**
- Create: `src/lib/performance/workload.ts`
- Test: `src/lib/performance/workload.test.ts`

**Interfaces:**

```ts
export type WipCell = { squad: string; project: string; points: number; issueCount: number };

export type WorkloadPerson = {
  userId: number;
  name: string;
  squad: string;
  primaryProject: string | null;
  utilizationStatus: "UNDER_UTILIZED" | "AS_EXPECTED" | "OVER_UTILIZED" | "UNKNOWN" | null;
  utilizationRatio: number | null;
  expectedPoints: number;
  completedPoint: number;
  wipIssues: number;
  wipSp: number;
};

export type WorkloadLock = { squad: string | null; project: string | null }; // null = all

export function buildWipMatrix(
  issues: Array<{
    assigneeId: number | null;
    projectKey: string | null;
    workflow: "done" | "in_progress" | "backlog";
    points: number;
  }>,
  squadByUserId: Map<number, string | null>
): { squads: string[]; projects: string[]; cells: WipCell[] };

export function filterCells(cells: WipCell[], lock: WorkloadLock): WipCell[];

export function personTouchesLock(
  personSquad: string,
  issueProjects: string[],
  lock: WorkloadLock
): boolean;
```

- [x] **Step 1: Write failing tests**

Create `src/lib/performance/workload.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildWipMatrix, filterCells, personTouchesLock } from "./workload";

const squadByUserId = new Map<number, string | null>([
  [1, "Checkout"],
  [2, "Discovery"],
  [3, null],
]);

const issues = [
  { assigneeId: 1, projectKey: "CHECK", workflow: "in_progress" as const, points: 13 },
  { assigneeId: 1, projectKey: "AF", workflow: "in_progress" as const, points: 8 },
  { assigneeId: 1, projectKey: "CHECK", workflow: "done" as const, points: 5 },
  { assigneeId: 2, projectKey: "AF", workflow: "in_progress" as const, points: 11 },
  { assigneeId: 3, projectKey: "AF", workflow: "in_progress" as const, points: 2 },
];

describe("buildWipMatrix", () => {
  it("sums only in-progress SP by assignee squad × issue project", () => {
    const { cells } = buildWipMatrix(issues, squadByUserId);
    const checkoutCheck = cells.find((c) => c.squad === "Checkout" && c.project === "CHECK");
    expect(checkoutCheck?.points).toBe(13);
    expect(checkoutCheck?.issueCount).toBe(1);
    expect(cells.find((c) => c.squad === "Checkout" && c.project === "AF")?.points).toBe(8);
  });

  it("labels null squad and null project as Unassigned", () => {
    const { cells } = buildWipMatrix(issues, squadByUserId);
    expect(cells.find((c) => c.squad === "Unassigned" && c.project === "AF")?.points).toBe(2);
  });
});

describe("filterCells AND lock", () => {
  const cells = buildWipMatrix(issues, squadByUserId).cells;

  it("keeps full grid when both unlocked", () => {
    expect(filterCells(cells, { squad: null, project: null }).length).toBeGreaterThan(1);
  });

  it("intersects squad AND project when both set", () => {
    const locked = filterCells(cells, { squad: "Checkout", project: "CHECK" });
    expect(locked).toHaveLength(1);
    expect(locked[0].points).toBe(13);
  });
});

describe("personTouchesLock", () => {
  it("requires both squad and any matching issue project", () => {
    expect(personTouchesLock("Checkout", ["AF", "CHECK"], { squad: "Checkout", project: "CHECK" })).toBe(true);
    expect(personTouchesLock("Checkout", ["AF"], { squad: "Checkout", project: "CHECK" })).toBe(false);
    expect(personTouchesLock("Discovery", ["CHECK"], { squad: "Checkout", project: "CHECK" })).toBe(false);
    expect(personTouchesLock("Checkout", ["AF"], { squad: null, project: null })).toBe(true);
  });
});
```

- [x] **Step 2: Run tests — expect FAIL**

```bash
npx vitest run src/lib/performance/workload.test.ts
```

Expected: fail resolving `./workload`.

- [x] **Step 3: Implement `workload.ts`**

Rules: skip issues with `assigneeId == null`. `workflow !== "in_progress"` does not add to cells (but still counts toward `issueProjects` for `personTouchesLock` when you collect projects separately in the API). Empty string keys → `"Unassigned"`. Sum points per (squad, project). `filterCells`: if `lock.squad` set, keep that squad; if `lock.project` set, keep that project.

- [x] **Step 4: Re-run tests — expect PASS**

```bash
npx vitest run src/lib/performance/workload.test.ts
```

- [x] **Step 5: Commit**

```bash
git add src/lib/performance/workload.ts src/lib/performance/workload.test.ts
git commit -m "Add Jira squad×project WIP matrix helpers for Workload."
```

---

### Task 2: Workload API

**Files:**
- Create: `src/app/api/performance/workload/route.ts`

**Interfaces — GET `/api/performance/workload`**

Query: `start_date` (required Y-m-d), `end_date` optional, `squad` optional, `project` optional, `refresh=true` optional.

Response (200):

```ts
{
  success: true;
  period: { start_date: string; end_date: string; working_days: number };
  lock: { squad: string | null; project: string | null };
  stats: {
    people_over: number;      // admin; 0 + omitted statuses for non-admin
    people_under: number;
    people_on_track: number;
    avg_utilization_pct: number | null; // admin only, else null
    wip_sp: number;
    wip_issues: number;
  };
  matrix: {
    squads: string[];    // sorted, after lock (single row if squad locked)
    projects: string[];  // sorted, after lock
    cells: WipCell[];    // include zeros for every visible squad×project pair
  };
  people: WorkloadPerson[]; // §2.3: strip utilization* for non-admins
  filter_options: { squads: string[]; projects: string[] }; // full in-scope lists, not locked
  meta: { empty_reason: string | null };
}
```

403 if missing `access_performance` or `!canViewEngineeringSections(user.role)`. 422 if dates invalid.

Load path (mirror `src/app/api/performance/route.ts`): `getPerfConfig`, `loadJiraUsers`, `loadRosterContext`, `applyRosterProfile`, `repairStaleIdsScope`, `resolveVisibleIds`, `loadIssues` inside `cached`. Then `buildTeamRows`, `classifyStatus` + `effectiveSP` per issue for matrix inputs, `squadByUserId` from rostered users.

Zero-fill the cartesian product of `matrix.squads` × `matrix.projects` so locked empty cells return `{ points: 0, issueCount: 0 }`.

- [x] **Step 1: Implement the route** (no dedicated HTTP test file unless one already exists for performance routes — logic is covered by Task 1; smoke with `npm test`).

- [x] **Step 2: `npm test` green**

- [x] **Step 3: Commit**

```bash
git add src/app/api/performance/workload/route.ts
git commit -m "Add GET /api/performance/workload for Jira squad and project load."
```

---

### Task 3: WorkloadView + page (canvas layout)

**Files:**
- Create: `src/components/performance/WorkloadView.tsx`
- Modify: `src/app/(authenticated)/performance/workload/page.tsx`
- Modify: `src/lib/nav.ts` (hint only)

**Page** — copy the semester default from `src/app/(authenticated)/performance/page.tsx`. Gate with `canViewEngineeringSections`; else `notFound()`. Stop using `EngineeringSectionPage`.

**View** — match the canvas:

1. Title “Workload”, date presets Semester / Month / 30 days + date inputs (same pattern as `TeamDashboard.applyPreset`).
2. `<select>` **Squad** (`All squads` + `filter_options.squads`) and **Jira project** (`All projects` + `filter_options.projects`). Changing either refetches or client-filters if the API already returned the full matrix: **prefer refetch with query params** so people lists stay issue-accurate.
3. Write URL: `/performance/workload?start_date=&end_date=&squad=&project=` (`squad`/`project` omitted when All). `router.replace` so back works.
4. Stats tiles from `stats`.
5. If both locks set: no grouped bar chart; show a one-line cell summary (`Checkout × CHECK · N SP`). Otherwise bars: expected/completed/WIP by remaining squads **or** completed/WIP by remaining projects. Inline SVG only (copy `Charts.tsx` bar helper; do not add a chart library). Skip expected series on the project cut.
6. Grid table: rows = `matrix.squads`, columns = `matrix.projects`, click cell → set both dropdowns + URL.
7. Admin: utilization mix bar + “Needs a conversation” (over-utilized or `wipIssues >= 4`).
8. People table; name → `/performance/people/{userId}`. Caption: primary project is most-common; grid uses every issue project.
9. Warning callout when a project is locked: utilization is still person-level.

URL on first load: if `searchParams` already contain `squad`/`project`, initialize selects from them.

- [x] **Step 1: Replace the stub page**

`src/app/(authenticated)/performance/workload/page.tsx` should look like Team Performance’s page: `getCurrentUser`, `notFound` if `!canViewEngineeringSections(user.role)`, `defaultStartDate`, pass `isAdmin={user.role === "admin"}` into `WorkloadView`.

- [x] **Step 2: Implement `WorkloadView.tsx` against the canvas**

Initial fetch:

```
GET /api/performance/workload?start_date={start}&end_date={end}&squad={squad}&project={project}
```

Loading: existing Team Dashboard opacity/skeleton pattern. Empty: `meta.empty_reason` (same strings as team API when possible).

- [x] **Step 3: Nav hint**

In `src/lib/nav.ts`, Workload hint: `"Capacity by squad & project"`.

- [x] **Step 4: `npm test && npm run lint`**

Fix `set-state-in-effect` the same way `TeamDashboard` already does (URL/`useSearchParams` sync in `useEffect` only for hydration from the URL, not for derived state).

- [x] **Step 5: Commit**

```bash
git add src/components/performance/WorkloadView.tsx \
  src/app/\(authenticated\)/performance/workload/page.tsx \
  src/lib/nav.ts
git commit -m "Ship Workload as a Jira squad and project capacity board."
```

---

### Task 4: Docs pointer

**Files:**
- Modify: `plan.md` (What’s next item B)
- Modify: `README.md` (one line under Extensions: Workload is Jira squad × project, not a stub)

- [x] **Step 1: In `plan.md`, change item B** — done, and further than originally scoped: Events shipped too (roster-scoped per-person GitHub activity, `/performance/events`), so plan.md's item B now reads "Shipped" for both rather than "Events as stub/hide."

- [x] **Step 2: README** — Workload and Events are both listed as shipped surfaces (README's "Surfaces today" line and "Extensions beyond the core PRD").

- [x] **Step 3: Commit** — folded into the docs-accuracy pass that closed this out.

```bash
git add plan.md README.md plan-workload.md
git commit -m "Point the roadmap at the Workload plan."
```

---

## Out of scope (do not implement in this plan)

- GitHub review load / stale PRs on Workload
- Drag-and-drop assignment, editing expected points, per-person leave
- Events page
- New Prisma models

## Manual test

1. Admin: `/performance/workload` — semester range, full grid, utilization tiles.
2. Lock Squad=one value — one grid row, stats shrink.
3. Lock Project=one key — one grid column.
4. Both — one cell; URL has both params; refresh keeps the lock.
5. Click a nonempty cell — both dropdowns set.
6. Manager/supervisor: no utilization % / mix; WIP grid and people remain.
7. Non-eng `user` role: 404 on page, 403 on API.
8. Compare one person’s WIP SP on Workload vs their in-progress points on Team Performance for the same dates (same classification).

## Canvas reminder

Layout and copy: [Workload page design](/Users/emile/.cursor/projects/Users-emile-Allofresh-performance/canvases/workload-page-design.canvas.tsx)

---

# Workload Analysis (per-person form) — shipped, rules, and what is left

Pages: `/performance/workload-analysis` (the form), `/performance/workload-analysis/overview` (team table), `/settings/workload-analysis` (template). Shipped in PRs #116 and #117.

## Formula rules (decided 2026-10-26)

- **Standing duties are a rate:** Daily, Weekly, Monthly = sum of Hour × frequency (22 / 4 / 1). Quarter, Semester, Year = (sum × frequency) ÷ 12. They never change with today's date, the join date or the toggle.
- **Project is measured work from Jira:** sum of Hour ÷ **months counted**.
- **Months counted ("Running", default):** from First Join (or 1 Jan, if later) to Resign Date (or the end of this month, for the current year). A part month counts by days; the current month counts whole. Past years use their own employment window; a future year, a person not employed that year, or the **Full year (12)** toggle gives 12.
- **Man power** = total man hours per month ÷ 176. 176 is standard capacity, so it does not change with the date. Leave is **not** subtracted (it would make people who took leave look more loaded).
- The form has an info bar that states all of this and shows the months counted for the person and year.

## Data rules worth remembering

- First Join and Resign Date are stored once per person (`workload_analysis_profiles`). Without a First Join the whole year is counted, so a mid-year joiner's Project hours look too low. The overview's **Dates** column and "Only people whose dates need checking" filter exist for this. On 2026-10-26, 72 of 85 people with 2026 issues had no First Join.
- Project hours follow each issue's **created date** (shared scoping rule, PRD §6.12). About 2% of story points cross a year boundary; about 4% (old issues still open) fall out of the new year. Left as is on purpose.
- Rows and Project hour overrides are saved per person **per year**. Sign-off ticks are per year; changing the signed form clears that year's ticks.
- Calendar import: recurring events only, counted while inside the year; owner-declined events and single occurrences over 12 h are skipped; one-off meetings are not counted. The .ics / .zip file import is read in the browser and never uploaded; the secret iCal address is stored encrypted and never returned to the client.

## Before this reaches production

Vercel does not run migrations. If production uses a different database than `.env`, apply these six with `prisma migrate deploy` first (never `migrate reset`): `20261026 add_person_calendar`, `20261027 add_workload_analysis_tables`, `20261028 rows_per_year`, `20261029 first_join_resign_date`, `20261030 acks`, `20261031 workload_analysis_signatory_users`. Never rename an applied migration; CI (`scripts/ci/check-migrations.sh`) now refuses it.

## Not done (deliberately left, in rough order)

1. **Fill in First Join / Resign Date** for the people the overview flags. Data entry, not code.
2. **Rehire:** one date range per person cannot describe someone who left and came back. Needs a table of employment ranges and a migration (ask before applying). Skip until it happens.
3. **Leave:** if wanted, show leave days as information next to the form, not as a reduction of 176.
4. **One-off meetings** as an optional monthly estimate (about 1,100 of 1,649 events in one real export are skipped).
5. Remove 3 unused legacy `settings` rows: `workload_analysis.person.49`, `workload_analysis.project.49.2025`, `workload_analysis.sections.49` (empty; not read by any code).
6. Audit notes still open: password max length, email validation, change-password rate limit. Plan the Prisma 7 move before 2027-01-25 (`docs/security-exceptions.md`). (The CI schema-drift check is done: `scripts/ci/check-migrations.sh`.)

## Sign-offs: who may assign, who may tick, and when ticks are cleared

The three boxes under the form (Dibuat / Diverifikasi / Disetujui oleh = creator / verifier / approver) each hold a **typed name** and a **link to an app user** (`creator_user_id`, `verifier_user_id`, `approver_user_id`). The name is display text and authorizes nothing.

**Who may tick or untick a box.** The user it is linked to, or an admin (`manage_settings`). Compared by user id, never by display name (an earlier version matched names, so anyone who could edit the form could type their own name and sign). A user who is renamed keeps their box; an account with the same name is a different person. A deactivated account cannot sign in, so its box can only be used by an admin.

**Who may assign or replace a signatory.** Anyone who may edit the form (the same scope as reading it) can type a name into an empty box or one nobody has acknowledged. The server then links the box:
- the name is resolved to exactly one active user (an exact full name wins, otherwise a whole-word match). No match, or more than one (two accounts called "Dewi Lestari"), leaves the box unlinked, which makes it admin-only;
- **only an admin may replace or remove a signatory who has already acknowledged**, in any year (403, nothing written). Un-acknowledged boxes, and a save that leaves the acknowledged signatory unchanged, are open to every editor;
- a non-admin cannot name **themselves** Verifier or Approver, nor Creator on someone else's form. **An employee may be Creator on their own form** (decided). A non-admin also cannot make **the person the form is about** its Verifier or Approver (nobody approves their own sheet; they may be Creator). A refused save writes nothing and clears nothing. The rules are `planSignatoryUsers()` and `selfAssignmentAllowed()` in `src/lib/performance/workloadAnalysis.ts`;
- admins may assign anyone, including themselves or the form's person.

**Existing forms (names typed before links existed).** They keep their names and ticks but are unlinked, so only an admin can tick them until an admin saves the form once. An admin's save links every name that resolves to one user, or relinks a box whose account is no longer active. The form tells the signatory why their box is locked and enables Save for an admin on an untouched form.

**What happens to acknowledgements when a box changes hands.**
- *Assigned, replaced, removed, or relinked to another account:* that box's acknowledgements are removed in **every** year, because the person who gave them is no longer the signatory. This holds even if the typed name is identical.
- *A box that only gained the link it never had (names unchanged):* an acknowledgement is **kept only if both** hold: the acknowledgement's recorded actor id **is** the newly linked user, and the content version recorded with it still equals the form's current content (header, names, dates, that year's hours and typed rows). Anything else requires a fresh acknowledgement: only a display name was recorded (even an exact, unique match: a name is not proof), nothing was recorded, the actor is someone else (for example an admin who ticked an unlinked box), the content version is missing or has changed. An ambiguous name does not link the box at all, so nothing changes. New acknowledgements record `byUserId` and `contentVersion`; those given before this release have neither, so a legacy tick on an unlinked box never survives being linked.
- *The form's content changed (header, a name, dates, that year's hours or rows):* that year's acknowledgements, all boxes, are removed (other years stay).
- A save with no year in the request clears every year's acknowledgements when the person-level content changes. A refused save changes nothing.

**Audit (the existing `audit_logs` table).** Every assignment change writes `workload_analysis.signatory_changed`: the row's user is who changed it, its time is when, and the details carry the person, role, kind (`assigned`, `replaced`, `removed`, `linked`, `relinked`), the previous and the new signatory **user ids**, and the acknowledgements removed or kept with their recorded actor id, time, the name that was recorded as evidence only, and the reason (`assignment_changed`, `content_changed`, `actor_mismatch`, `actor_unknown`, `version_unknown`, `version_changed`, `matched`). Acknowledgements removed because the content changed are also written as `workload_analysis.acknowledgements_cleared`. Every tick, untick and save is audited too. Nothing else stores the historical acknowledgement once it is removed from the form, so the audit row is the evidence.

**Concurrent edits and stale views.**
- A save and a tick on the same person run one at a time under a per-person Postgres advisory lock, in one transaction (`withPersonLock`), so a tick cannot land between a save's read of the old form and its write of the new one. `signoff.db.test.ts` reproduces the race on a real database and fails without the lock.
- A tick must carry the **version** of the form the signatory was looking at (a fingerprint of the header, names, links, dates and the year's hours and rows). If the form changed after they opened it, the tick is refused (409, "reload and check it") and nothing is written. Removing a tick needs no version.

**Open decision.** Link existing forms with a one-off script instead of an admin re-saving each one.
