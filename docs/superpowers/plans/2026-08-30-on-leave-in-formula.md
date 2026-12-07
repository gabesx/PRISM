# On-leave in expected-SP / utilisation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin record per-person leave days so utilisation (assigned ÷ expected) uses a reduced capacity for that person, without changing Score, completion %, or KPI colour.

**Architecture:** Public holidays already shrink **everyone's** expected SP by dropping weekdays from `workingDays()` in `src/lib/performance/dates.ts`. Leave is the same exclusion, but a **per-person extra date set**. `buildTeamRows()` currently receives one org-wide `expectedPoints` scalar; it will compute expected SP inside the per-user loop from `(start, end, cfg, that user's leave dates)`. Score stays `completed_point ± defects − 2×bugs` and never reads expected SP.

**Tech Stack:** Next.js App Router (read `node_modules/next/dist/docs/` before routing/API changes), TypeScript, Prisma + Postgres, Vitest (`src/**/*.test.ts`).

**Spec (locked from current code + this plan):**

- Leave is **full Jakarta calendar days** (`YYYY-MM-DD`) on a `JiraUser`, not half-days, not an HR feed.
- A leave date that falls on a **weekend or an already-excluded public holiday does not subtract again**.
- Org `period.working_days` on Team/Workload **stays holiday-only** (the range's calendar). Person `expected_points` uses person working days.
- If a person has **zero remaining working days** in the range, `expected_points` is `0` and utilisation is `UNKNOWN` / `ratio: null` (existing `utilization()` branch when `expected <= 0`).
- Score, `completion_rate`, `kpi_state` **do not change**.
- Admins manage leave under Settings → Team roster → **On leave**. Writes call `bumpCacheVersion()` like squad-roster edits.

## Global Constraints

- `expected_sp_per_week` default remains `50`; formula remains `round2(perWeek * workingDays / 5)`.
- Holidays: `performance.use_indonesian_holidays` + `performance.indonesian_holidays`; weekends are always excluded.
- Utilisation bands: under if ratio `< utilizationUnderMaxRatio` (default `0.8`), over if `> utilizationOverMinRatio` (default `1.1`), else `AS_EXPECTED`.
- Score and utilisation remain **admin-only** on Team (`ADMIN_ONLY_ROW_KEYS`); Workload still redacts `utilizationStatus` / `utilizationRatio` for non-admins.
- `leave_days` on a team row is factual (count of leave dates that actually reduced working days in the range) and is **not** admin-only.
- Cache logical keys that change **row shape**: bump `performance:team_filtered_rows_v5` → `_v6` and `performance:workload_v5` → `_v6`.
- Timezone for “today” remains `APP_TIMEZONE` default `Asia/Jakarta`. Working-day iteration stays UTC date strings (`dates.ts` `toUtc` / `dateStr`) — do not invent a second calendar.
- YAGNI: no half-days, no Jira “out of office”, no leave on Score, no digest skip for personal leave (holidays already skip daily digest org-wide).

---

## How the current formulas work (read this before coding)

```mermaid
flowchart LR
  range["start_date → end_date"] --> wd["workingDays: weekdays minus holidays"]
  wd --> exp["expectedPoints = SP/week × wd / 5"]
  issues["Jira issues in range"] --> row["buildTeamRows per person"]
  exp --> row
  row --> util["utilisation = total_point / expected"]
  row --> score["score = completed_point ± defects − 2×bugs"]
```

**Score (Team `/performance`, admin column, also leaderboard / person quality):**  
`src/lib/performance/team.ts` `buildTeamRows`. Engineers: `round2(completedPoint - defectCount - 2 * bugCount)`. QA/TE: `round2(completedPoint + defectCount - 2 * bugCount)`. Only **done** effective SP counts. In-progress earns `0`. Quality attribution: QA/TE reporter-or-owner; others assignee-or-owner. **Does not use holidays, working days, or expected SP.** Tests: `src/lib/performance/buildTeamRows.test.ts` `describe("buildTeamRows — §6.9 score")`.

**Utilisation (Team + Workload, admin):**  
`utilization(totalPoint, expectedPoints, cfg)` in `team.ts`: ratio `round4(assigned / expected)` where assigned is **all** attributed effective SP in the period (`total_point`), not completed. Workload maps `utilizationStatus` / `utilizationRatio` / `expectedPoints` from the same rows (`src/app/api/performance/workload/route.ts`). Project lock does **not** split expected SP by project (amber copy in `WorkloadView.tsx`).

**Holidays (Aug 2026 defaults in `DEFAULT_INDONESIAN_HOLIDAYS`):**  
`2026-08-17` (Mon) and `2026-08-25` (Tue) drop out when the toggle is on. Week `2026-08-17`–`2026-08-21`: 4 working days → expected `40` at 50 SP/week (would be `50` with holidays off). Semester-style `2026-07-01`–`2026-08-30`: 41 vs 43 weekdays → `410` vs `430`. Header copy on Team: “Working days exclude weekends and Indonesian public holidays.”

**Workload vs Team:** Same `buildTeamRows` + same `expectedPoints(start, end, cfg)`. Workload does not show Score. Both pages share `/api/performance` vs `/api/performance/workload` but not two formulas.

---

## File map

| File | Role |
|---|---|
| `src/lib/performance/dates.ts` | Org working days; extra excluded dates for leave |
| `src/lib/performance/dates.test.ts` | Holiday + leave overlap tests |
| `src/lib/performance/team.ts` | Per-person expected + `leave_days`; utilisation unchanged besides input |
| `src/lib/performance/buildTeamRows.test.ts` | Leave lowers expected / util; score unchanged |
| `src/lib/performance/leave.ts` (create) | Load leave dates by `jiraUserId` |
| `src/lib/performance/leave.test.ts` (create) | Grouping / empty |
| `prisma/schema.prisma` | `PersonLeaveDay` |
| `prisma/migrations/20260830000000_person_leave_day/migration.sql` | Table |
| `src/app/api/settings/person-leave/route.ts` (create) | Admin CRUD |
| `src/components/PersonLeaveEditor.tsx` (create) | Roster tab UI |
| `src/components/TeamRosterTabs.tsx` | Third tab |
| `src/lib/performance/team.ts` `loadTeamRowsCached` | Pass dates + leave map; cache `_v6` |
| `src/app/api/performance/workload/route.ts` | Same; cache `_v6` |
| `src/lib/performance/personPage.ts` | Person expected uses leave |
| `src/lib/performance/userDetail.ts` | Same |
| `src/lib/performance/digest.ts` | Same |
| `src/app/api/performance/export/route.ts` | Add `leave_days` column |
| `src/components/performance/TeamDashboard.tsx` | Copy: leave + holidays |
| `src/components/performance/WorkloadView.tsx` | Copy: leave lowers person expected |
| `src/components/GeneralSettingsForm.tsx` | Holiday hint: leave is per-person on roster, not this list |

---

### Task 1: Extra excluded dates on `workingDays` / `expectedPoints`

**Files:**
- Modify: `src/lib/performance/dates.ts`
- Test: `src/lib/performance/dates.test.ts`

**Interfaces:**
- Consumes: existing `HolidayConfig` / `ExpectedConfig`
- Produces: `workingDays(start, end, cfg, extraExcluded?: Iterable<string>): number` and `expectedPoints(start, end, cfg, extraExcluded?: Iterable<string>): number` — later tasks pass each person's leave `YYYY-MM-DD` list as `extraExcluded`

- [ ] **Step 1: Write the failing tests**

Add to `src/lib/performance/dates.test.ts` inside the existing `workingDays` / `expectedPoints` describes:

```ts
  it("does not subtract a leave date that is already a weekend", () => {
    const cfg = { useIndonesianHolidays: false, indonesianHolidays: [] as string[] };
    // Sat 2026-01-10
    expect(workingDays("2026-01-05", "2026-01-11", cfg, ["2026-01-10"])).toBe(5);
  });

  it("does not subtract a leave date that is already a public holiday", () => {
    const cfg = {
      useIndonesianHolidays: true,
      indonesianHolidays: ["2026-01-06"],
    };
    // Mon–Fri minus Tue holiday; leave on that Tuesday is a no-op
    expect(workingDays("2026-01-05", "2026-01-09", cfg, ["2026-01-06"])).toBe(4);
    expect(expectedPoints("2026-01-05", "2026-01-09", cfg, ["2026-01-06"])).toBe(40);
  });

  it("subtracts a weekday leave that is not a holiday", () => {
    const cfg = { useIndonesianHolidays: false, indonesianHolidays: [] as string[] };
    // Mon–Fri minus Wednesday leave → 4 days → 40 SP
    expect(workingDays("2026-01-05", "2026-01-09", cfg, ["2026-01-07"])).toBe(4);
    expect(expectedPoints("2026-01-05", "2026-01-09", { ...cfg, expectedSpPerWeek: 50 }, ["2026-01-07"])).toBe(40);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/dates.test.ts`

Expected: FAIL — `workingDays` / `expectedPoints` do not accept a fourth argument (or ignore it).

- [ ] **Step 3: Minimal implementation**

In `src/lib/performance/dates.ts`, change `workingDays` and `expectedPoints` to:

```ts
export function workingDays(
  start: string,
  end: string,
  cfg: HolidayConfig,
  extraExcluded?: Iterable<string>
): number {
  if (end < start) return 0;
  const holidays = cfg.useIndonesianHolidays ? new Set(cfg.indonesianHolidays) : null;
  const extra = extraExcluded ? new Set(extraExcluded) : null;
  let count = 0;
  const d = toUtc(start);
  const endDate = toUtc(end);
  while (d <= endDate) {
    const dow = d.getUTCDay();
    const s = dateStr(d);
    if (dow !== 0 && dow !== 6 && !holidays?.has(s) && !extra?.has(s)) count++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return count;
}

export function expectedPoints(
  start: string,
  end: string | null,
  cfg: ExpectedConfig,
  extraExcluded?: Iterable<string>
): number {
  const e = end ?? todayStr();
  if (e < start) return 0;
  const perWeek = cfg.expectedSpPerWeek ?? DEFAULT_EXPECTED_SP_PER_WEEK;
  return round2((perWeek * workingDays(start, e, cfg, extraExcluded)) / WORKING_DAYS_PER_WEEK);
}
```

Leave `isWorkingDay` as `workingDays(ymd, ymd, cfg) === 1` (no personal leave). Digests that skip weekends/holidays must not start treating one person's leave as an org holiday.

- [ ] **Step 4: Re-run tests**

Run: `npx vitest run src/lib/performance/dates.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/dates.ts src/lib/performance/dates.test.ts
git commit -m "$(cat <<'EOF'
feat: exclude per-person leave dates from working-day capacity

Public holidays stay org-wide; an extra date set lets utilisation pro-rate expected SP without double-counting weekends or holidays.
EOF
)"
```

---

### Task 2: Per-person expected SP and `leave_days` in `buildTeamRows`

**Files:**
- Modify: `src/lib/performance/team.ts` (`TeamRow`, `buildTeamRows`)
- Test: `src/lib/performance/buildTeamRows.test.ts`

**Interfaces:**
- Consumes: `expectedPoints(start, end, cfg, extraExcluded)` from Task 1
- Produces: `TeamRow.leave_days: number`; `buildTeamRows` args `startDate: string`, `endDate: string | null`, `leaveDatesByUserId?: Map<number, string[]>` instead of a single `expectedPoints: number`. Callers in later tasks must pass the range.

- [ ] **Step 1: Write the failing tests**

In `src/lib/performance/buildTeamRows.test.ts`, change the helper to pass a range (use `2026-01-05`–`2026-01-09`, five weekdays, holidays off via `cfg`). Then add:

```ts
describe("buildTeamRows — leave vs score and utilisation", () => {
  const week = { startDate: "2026-01-05", endDate: "2026-01-09" };

  it("lowers expected points and can flip utilisation without changing score", () => {
    const issues = [
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 40, estimatedStoryPoint: 40 }),
    ];
    const leave = new Map<number, string[]>([[1, ["2026-01-07"]]]); // Wed
    const rows = buildTeamRows({
      cfg,
      allIssues: issues,
      jiraUsers: [ALICE],
      ...week,
      leaveDatesByUserId: leave,
    });
    // 50 × 4/5 = 40 expected; assigned 40 → ratio 1.0 AS_EXPECTED
    // without leave, expected 50, ratio 0.8 exactly — still not UNDER (< 0.8)
    expect(rows[0].leave_days).toBe(1);
    expect(rows[0].expected_points).toBe(40);
    expect(rows[0].score).toBe(40);
    expect(rows[0].utilization_ratio).toBe(1);
    expect(rows[0].utilization_status).toBe("AS_EXPECTED");
  });

  it("does not count weekend leave as a leave day for capacity", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-11",
      leaveDatesByUserId: new Map([[1, ["2026-01-10"]]]),
    });
    expect(rows[0].leave_days).toBe(0);
    expect(rows[0].expected_points).toBe(50);
  });

  it("sets utilisation UNKNOWN when leave covers every working day", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 1, estimatedStoryPoint: 1 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-09",
      leaveDatesByUserId: new Map([[1, ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"]]]),
    });
    expect(rows[0].expected_points).toBe(0);
    expect(rows[0].utilization_status).toBe("UNKNOWN");
    expect(rows[0].utilization_ratio).toBeNull();
    expect(rows[0].score).toBe(1);
  });
});
```

Update the existing `const build = (...)` helper: drop `expectedPoints = 10` and pass `startDate: "2026-01-05", endDate: "2026-01-06"` (Tue–Wed = 2 working days → expected `20` at 50/week). **Existing tests that assert `expected_points: 10` must be updated to `20`**, or keep a 1-day range: `startDate`=`endDate`=`2026-01-05` → 1 working day → `expected_points` `10`. Prefer the one-day range so existing `expectedPoints = 10` assertions stay valid:

```ts
const build = (issues: ReturnType<typeof testIssue>[], users = [ALICE]) =>
  buildTeamRows({
    cfg,
    allIssues: issues,
    jiraUsers: users,
    startDate: "2026-01-05",
    endDate: "2026-01-05",
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/buildTeamRows.test.ts`

Expected: FAIL on missing args / `leave_days`.

- [ ] **Step 3: Implement**

In `src/lib/performance/team.ts`:

1. Add `leave_days: number` to `TeamRow` (after `expected_points`).
2. Replace `expectedPoints: number` on `buildTeamRows` args with:

```ts
  startDate: string;
  endDate: string | null;
  leaveDatesByUserId?: Map<number, string[]>;
```

3. Inside the user loop, before `utilization(...)`:

```ts
    const leaveDates = leaveDatesByUserId?.get(ju.id) ?? [];
    const personExpected = expectedPoints(startDate, endDate, cfg, leaveDates);
    const orgDays = workingDays(startDate, endDate ?? todayStr(), cfg);
    const personDays = workingDays(startDate, endDate ?? todayStr(), cfg, leaveDates);
    const leaveDays = Math.max(0, orgDays - personDays);
    const util = utilization(totalPoint, personExpected, cfg);
```

Import `workingDays` and `todayStr` from `./dates` (already imports `expectedPoints`).

4. Set `expected_points: personExpected` and `leave_days: leaveDays` on the pushed row.

Update every **in-repo TypeScript caller** of `buildTeamRows` in this same commit if the project otherwise will not typecheck — if a caller is not ready, keep a temporary overload **is not allowed**. Update:

- `loadTeamRowsCached` in this file: pass `startDate`, `endDate`, bump key to `performance:team_filtered_rows_v6:...`. Leave map can be `undefined` until Task 4.
- `src/lib/performance/userDetail.ts`
- `src/lib/performance/personPage.ts` (`computeSquadPeerContext`)
- `src/lib/performance/digest.ts`
- `src/app/api/performance/workload/route.ts` (also bump `performance:workload_v6`)
- any other compile errors from `npx tsc --noEmit`

For this task, pass `leaveDatesByUserId` only from tests; production callers may omit it (everyone still shares holiday-only expected).

- [ ] **Step 4: Re-run tests**

Run: `npx vitest run src/lib/performance/buildTeamRows.test.ts src/lib/performance/team.test.ts src/lib/performance/loadTeamRowsCached.test.ts src/app/api/performance/workload/route.test.ts`

Expected: PASS (workload tests that mock `buildTeamRows` should still pass).

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/team.ts src/lib/performance/buildTeamRows.test.ts src/lib/performance/userDetail.ts src/lib/performance/personPage.ts src/lib/performance/digest.ts src/app/api/performance/workload/route.ts
git commit -m "$(cat <<'EOF'
feat: compute expected SP per person so leave can shrink utilisation

Score still uses completed points and quality only; expected SP is no longer a single org scalar on each row.
EOF
)"
```

---

### Task 3: `PersonLeaveDay` table and loader

**Files:**
- Modify: `prisma/schema.prisma` (after `JiraUser`)
- Create: `prisma/migrations/20260830000000_person_leave_day/migration.sql`
- Create: `src/lib/performance/leave.ts`
- Test: `src/lib/performance/leave.test.ts`

**Interfaces:**
- Consumes: `JiraUser.id`
- Produces: `loadLeaveDatesByUserId(userIds: number[]): Promise<Map<number, string[]>>` with dates as `YYYY-MM-DD` (`onDate` stored as `DateTime @db.Date`, serialized with `toISOString().slice(0, 10)` or Prisma date string)

- [ ] **Step 1: Schema + migration**

Add to `prisma/schema.prisma` on `JiraUser`:

```prisma
  leaveDays PersonLeaveDay[]
```

New model:

```prisma
model PersonLeaveDay {
  id         Int      @id @default(autoincrement())
  jiraUserId Int      @map("jira_user_id")
  jiraUser   JiraUser @relation(fields: [jiraUserId], references: [id], onDelete: Cascade)
  onDate     DateTime @map("on_date") @db.Date
  createdAt  DateTime @default(now()) @map("created_at")

  @@unique([jiraUserId, onDate])
  @@index([onDate])
  @@map("person_leave_days")
}
```

`prisma/migrations/20260830000000_person_leave_day/migration.sql`:

```sql
-- CreateTable
CREATE TABLE "person_leave_days" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "on_date" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_leave_days_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "person_leave_days_jira_user_id_on_date_key" ON "person_leave_days"("jira_user_id", "on_date");
CREATE INDEX "person_leave_days_on_date_idx" ON "person_leave_days"("on_date");

ALTER TABLE "person_leave_days" ADD CONSTRAINT "person_leave_days_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

Run: `npx prisma generate`

- [ ] **Step 2: Failing loader test**

Create `src/lib/performance/leave.test.ts`. Mock `prisma` the same way as other lib tests that hit the db helper — if the repo's pattern is `vi.mock("@/lib/db")`, follow `src/lib/performance/` existing prisma mocks. If none exist, test a **pure** `groupLeaveDates(rows: { jiraUserId: number; onDate: Date }[]): Map<number, string[]>` exported from `leave.ts` and keep the prisma query thin:

```ts
import { describe, expect, it } from "vitest";
import { groupLeaveDates } from "@/lib/performance/leave";

describe("groupLeaveDates", () => {
  it("groups YYYY-MM-DD strings per user", () => {
    const map = groupLeaveDates([
      { jiraUserId: 1, onDate: new Date("2026-01-07T00:00:00.000Z") },
      { jiraUserId: 1, onDate: new Date("2026-01-08T00:00:00.000Z") },
      { jiraUserId: 2, onDate: new Date("2026-01-07T00:00:00.000Z") },
    ]);
    expect(map.get(1)).toEqual(["2026-01-07", "2026-01-08"]);
    expect(map.get(2)).toEqual(["2026-01-07"]);
  });

  it("returns an empty map for no rows", () => {
    expect(groupLeaveDates([]).size).toBe(0);
  });
});
```

- [ ] **Step 3: Implement `leave.ts`**

```ts
import { prisma } from "@/lib/db";

export function groupLeaveDates(
  rows: { jiraUserId: number; onDate: Date }[]
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  for (const row of rows) {
    const ymd = row.onDate.toISOString().slice(0, 10);
    const list = map.get(row.jiraUserId);
    if (list) list.push(ymd);
    else map.set(row.jiraUserId, [ymd]);
  }
  return map;
}

export async function loadLeaveDatesByUserId(userIds: number[]): Promise<Map<number, string[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.personLeaveDay.findMany({
    where: { jiraUserId: { in: userIds } },
    select: { jiraUserId: true, onDate: true },
  });
  return groupLeaveDates(rows);
}
```

If Prisma Date `@db.Date` comes back as midnight UTC, `toISOString().slice(0, 10)` is the stored calendar day. Do not convert through `Asia/Jakarta` here.

- [ ] **Step 4: Run tests**

Run: `npx vitest run src/lib/performance/leave.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add prisma/schema.prisma prisma/migrations/20260830000000_person_leave_day/migration.sql src/lib/performance/leave.ts src/lib/performance/leave.test.ts
git commit -m "$(cat <<'EOF'
feat: store per-person leave days on jira users

Capacity math can load a date list per person instead of overloading the org holiday setting.
EOF
)"
```

---

### Task 4: Wire leave into Team, Workload, person page, digest

**Files:**
- Modify: `src/lib/performance/team.ts` (`loadTeamRowsCached`)
- Modify: `src/app/api/performance/workload/route.ts`
- Modify: `src/lib/performance/personPage.ts`
- Modify: `src/lib/performance/userDetail.ts` (callers that pass expected)
- Modify: `src/lib/performance/digest.ts`
- Modify: `src/app/api/users/[id]/performance/route.ts` and `status-log` / export user routes if they still pass org `expectedPoints` / `workingDays` into `buildUserDetail`
- Modify: `src/app/api/performance/export/route.ts` — add `"leave_days"` to the column list next to `expected_points`
- Test: extend `src/lib/performance/loadTeamRowsCached.test.ts` **or** `buildTeamRows` coverage already in Task 2; add one mocked prisma test only if `loadTeamRowsCached` is tested with a fake leave map via injecting `loadLeaveDatesByUserId`

**Interfaces:**
- Consumes: `loadLeaveDatesByUserId(ids)`
- Produces: every `buildTeamRows` / `buildUserDetail` path uses that person's leave dates for expected SP

- [ ] **Step 1: Failing export / cached-build assertion**

If `src/lib/performance/loadTeamRowsCached.test.ts` asserts the cache key, update `team_filtered_rows_v5` → `v6`.

In `src/app/api/performance/export/route.ts` tests (if any list headers), expect `leave_days`. If no export test exists, add a unit assertion on the exported `COLUMNS` array in a small test next to the route, or grep the file and add:

```ts
expect(EXPORT_COLUMNS).toContain("leave_days");
```

(Use the actual exported name in that file.)

- [ ] **Step 2: Run to see fail**

Run: `npx vitest run src/lib/performance/loadTeamRowsCached.test.ts`

- [ ] **Step 3: Wire**

`loadTeamRowsCached`: after `candidates` is known:

```ts
    const leaveDatesByUserId = await loadLeaveDatesByUserId(candidates.map((u) => u.id));
    const rows = buildTeamRows({
      cfg,
      allIssues: issues,
      jiraUsers: candidates,
      startDate,
      endDate,
      leaveDatesByUserId,
      divisionOf,
    });
```

Workload cached builder: `loadLeaveDatesByUserId(jiraUsers.map((u) => u.id))` and pass into `buildTeamRows`. Remove the unused org `const expected = expectedPoints(...)` inside that builder if it only fed `buildTeamRows`. Keep `workingDays(startDate, resolvedEnd, cfg)` for `period.working_days` (org calendar).

Person page: `const leave = (await loadLeaveDatesByUserId([target.id])).get(target.id);` then `expectedPoints(startDate, endDate, cfg, leave)` and `workingDays(..., leave)` for the **person** metrics tiles. Squad peer `computeSquadPeerContext` must load leave for all `jiraUsers` in that call, not reuse the target's expected for everyone.

Digest: load leave for the user ids it builds rows for.

User performance routes: pass personal leave into `workingDays` / `expectedPoints` the same way.

- [ ] **Step 4: Tests**

Run: `npx vitest run src/lib/performance/loadTeamRowsCached.test.ts src/lib/performance/personPage.test.ts src/lib/performance/userDetail.test.ts src/lib/performance/digest.test.ts src/app/api/performance/workload/route.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/team.ts src/app/api/performance/workload/route.ts src/lib/performance/personPage.ts src/lib/performance/userDetail.ts src/lib/performance/digest.ts src/app/api/performance/export/route.ts src/app/api/users
git commit -m "$(cat <<'EOF'
feat: apply stored leave days to team, workload, and person expected SP

Org working-day headers stay holiday-based; only the person's capacity and utilisation move.
EOF
)"
```

---

### Task 5: Admin API + Team roster “On leave” tab

**Files:**
- Create: `src/app/api/settings/person-leave/route.ts`
- Create: `src/app/api/settings/person-leave/route.test.ts`
- Create: `src/components/PersonLeaveEditor.tsx`
- Modify: `src/components/TeamRosterTabs.tsx`
- Modify: `src/app/(authenticated)/settings/squad/page.tsx` (pass `jiraUsers` already present)

**Interfaces:**
- Consumes: `manage_users` permission (same as squad roster)
- Produces: `GET` `{ success, days: { id, jiraUserId, onDate, name }[] }`; `POST` `{ jiraUserId, onDate }`; `DELETE` `{ id }`. All mutating handlers call `bumpCacheVersion()` and write `auditLog` action `performance.person_leave_updated`.

- [ ] **Step 1: Failing route tests**

Mirror `src/app/api/settings/` existing tests if present; otherwise follow `src/app/api/performance/workload/route.test.ts` auth mocking.

`POST` without `manage_users` → 403.  
`POST` with invalid date → 422.  
`POST` duplicate unique → 409 or 200 idempotent — **pick 200 idempotent**: `upsert` on `jiraUserId_onDate`.

- [ ] **Step 2: Run fail**

Run: `npx vitest run src/app/api/settings/person-leave/route.test.ts`

- [ ] **Step 3: Implement route**

```ts
// POST body: { jiraUserId: number, onDate: string }
// onDate must pass isValidDateStr from dates.ts
// prisma.personLeaveDay.upsert({
//   where: { jiraUserId_onDate: { jiraUserId, onDate: new Date(onDate + "T00:00:00.000Z") } },
//   create: { jiraUserId, onDate: new Date(onDate + "T00:00:00.000Z") },
//   update: {},
// })
// await bumpCacheVersion()
```

`DELETE`: query `?id=` or JSON `{ id }`. 404 if missing.

`GET`: join `jiraUser.name`, order by `onDate` desc.

- [ ] **Step 4: UI**

`TeamRosterTabs.tsx`: `TABS = ["Roster", "GitHub mapping", "On leave"]`; `tab=leave` → `PersonLeaveEditor`.

`PersonLeaveEditor.tsx`: list `jiraUsers` (props from squad page), date input, add button `POST /api/settings/person-leave`, list upcoming days with remove. Keep styling consistent with `SquadRosterEditor` (slate, no new CSS framework). Empty state: “No leave recorded. Weekday leave days reduce that person’s expected SP and utilisation; weekends and public holidays are already excluded.”

- [ ] **Step 5: Commit**

```bash
git add src/app/api/settings/person-leave src/components/PersonLeaveEditor.tsx src/components/TeamRosterTabs.tsx
git commit -m "$(cat <<'EOF'
feat: let admins record on-leave days from the team roster

Leave writes bump the performance cache so Team and Workload utilisation update on the next load.
EOF
)"
```

---

### Task 6: Copy on Team and Workload

**Files:**
- Modify: `src/components/performance/TeamDashboard.tsx` (filter footnote ~line 647 and metric definitions ~line 656)
- Modify: `src/components/performance/WorkloadView.tsx` (project-lock amber copy ~line 517)
- Modify: `src/components/GeneralSettingsForm.tsx` holiday list hint

**Interfaces:** none for later tasks.

- [ ] **Step 1: Change copy (no unit test; verify in browser)**

Team footnote:

```
End date defaults to today. Working days exclude weekends and Indonesian public holidays. A person's expected SP also excludes their recorded leave weekdays (Settings → Team roster → On leave).
```

Utilisation definition:

```
Utilisation — assigned ÷ expected points (expected is weekly capacity × that person's working days ÷ 5, after holidays and their leave); under < 0.8, over > 1.1.
```

Score definition: **unchanged**.

Workload amber (when project locked): keep person-level sentence; add “Leave days reduce that person, not the project.”

General settings holiday hint: append “Personal leave is not this list — use Team roster → On leave.”

- [ ] **Step 2: Verify UI**

With `.env` loaded, run the app on **`VERIFY_PORT` (default 3017)** via `.cursor/skills/verify-performance/bin/verify-performance` — do not take over the user's `localhost:3000`. Login as admin. Open `/performance` and `/performance/workload` for a range that includes `2026-08-17`. Confirm header working days dropped the holiday. Add a weekday leave for one person, reload with `refresh=true` if needed, confirm that person's utilisation expected dropped and Score did not. Non-admin: utilisation/score still hidden; leave editor 403.

- [ ] **Step 3: Commit**

```bash
git add src/components/performance/TeamDashboard.tsx src/components/performance/WorkloadView.tsx src/components/GeneralSettingsForm.tsx
git commit -m "$(cat <<'EOF'
docs: explain that leave shrinks person expected SP, not score

Stops holidays and leave from being confused as the same settings list.
EOF
)"
```

---

## Self-review

1. **Spec coverage:** Score untouched — Task 2 tests. Holiday overlap — Task 1. Per-person expected — Tasks 2–4. Admin entry — Task 5. Copy — Task 6. Cache bump — Tasks 2 and 5. UNKNOWN when fully on leave — Task 2.
2. **Placeholders:** none.
3. **Types:** `leaveDatesByUserId: Map<number, string[]>`; `TeamRow.leave_days: number`; cache `v6`.

**Out of scope:** half-days, HR/Jira sync, changing Score for “time not working”, applying personal leave to project daily digest silence.
