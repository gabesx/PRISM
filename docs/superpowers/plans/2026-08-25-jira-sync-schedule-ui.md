# Jira Sync Schedule UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the bare "Auto-sync interval (minutes)" number field with a proper Jira sync schedule UI (enable toggle, Daily/Weekly/Monthly/Custom frequency, run-time hour, weekday multi-select), without changing any *other* sync (SCM, Confluence) and without silently changing an existing install's effective sync cadence.

**Architecture:** All new decision logic is a pure, fully-tested function (`jiraSyncDue`) in `syncSchedule.ts`, following the exact shape of the existing `digestDue` function in `digest.ts` — same file family, same "trigger is a floor, gate decides whether *this* tick counts" model this codebase already uses for the weekly digest. `scheduler.ts`'s `runScheduledSyncIfDue` becomes thin glue: read settings, build a config object, call `jiraSyncDue`, act on the result — unit-tested indirectly through `jiraSyncDue`'s own tests, same as today (there is no `scheduler.test.ts`; the pure logic carries the test weight, matching this codebase's existing convention). The UI is a new small presentational component (`JiraSyncScheduleCard.tsx`) that reads/writes the same `values`/`setValue` state `GeneralSettingsForm.tsx` already uses for every other setting, so it rides along on the existing single "Save" button — no new API route.

**Tech Stack:** Next.js 16 (App Router), TypeScript, Vitest, Prisma/Postgres (settings table), Tailwind (existing utility classes only, no new dependencies).

**Spec:** No separate spec document — this plan is the spec, written directly from a confirmed scope conversation with the user (Jira sync only; scheduling controls only, no JQL/batch/limit controls) and a full reading of the existing scheduling architecture (`syncSchedule.ts`, `scheduler.ts`, `digest.ts`'s `digestDue`, `GeneralSettingsForm.tsx`).

## Global Constraints

- **Jira sync only.** Do not touch `scm.auto_sync_frequency` (GitHub) or the Confluence scheduler (`confluenceScheduler.ts`) — those keep their current settings and UI, unchanged.
- **Scheduling controls only.** No JQL query override, batch size, or max-issues-limit controls — those aren't concepts this app's Jira sync has today and the user explicitly said not to add them.
- **The cron trigger cannot change.** `vercel.json`'s `crons[0].schedule` stays `"0 1 * * *"` (once daily, Vercel Hobby plan limitation) — this plan does not touch `vercel.json` or `CRON_SCHEDULE`. Everything this plan builds is a richer *gate* on top of that fixed once-daily trigger, exactly how `performance.auto_sync_interval_minutes` already works today.
- **"Run Time" cannot move the production cron.** The Hobby cron always fires at 01:00 UTC (08:00 WIB). A configured hour that doesn't match is informational, not a skip reason — mirror `digestDue`'s existing rule exactly (`digest.ts:130`): `if (triggerHourWib === null && hourJakarta(now) !== cfg.hour) return { due: false, reason: "wrong_hour" }`. On Vercel (`triggerHourWib` is a number, never `null`), the hour check never blocks a sync. Only the local dev ticker (`triggerHourWib === null`, fires every 1 minute) actually enforces the configured hour. The UI must say this explicitly (hint text), not let the admin believe they've picked when production actually syncs.
- **No silent cadence change for an existing install.** The new settings default to values that reproduce today's actual default behavior exactly: `auto_sync_frequency: "daily"`, `auto_sync_enabled: true`, `auto_sync_hour: 8` (`cronTriggerHourWib()`, same as `performance.digest.hour`'s existing default — see `syncSchedule.test.ts:50-53` for the precedent this must also satisfy). `performance.auto_sync_interval_minutes` stops being read anywhere after Task 2, but stays in `SETTING_DEFAULTS` (nothing deletes the setting or its stored value). If an install had customized it away from `1440`, Task 3's UI shows a one-time hint surfacing the old value so the admin notices and reconfigures — not a silent revert to daily.
- Every task must leave `npx tsc --noEmit`, `npx vitest run`, and `npx eslint <changed files>` clean before its commit.
- One commit per task.
- Reuse `localDateStr` (`src/lib/performance/dates.ts:33`) for calendar-day identity — do not write a new date-formatting helper.
- Match `digest.ts`'s existing Jakarta-timezone helpers (`weekdayJakarta`, `hourJakarta`) rather than duplicating timezone math — Task 1's first step exports them from `digest.ts` for `syncSchedule.ts` to import.

## Verified current state (read before starting)

- `vercel.json`: one cron, `"0 1 * * *"`, path `/api/cron/sync`.
- `src/lib/performance/syncSchedule.ts`: owns `CRON_SCHEDULE`, `CRON_TICK_MINUTES` (1440), `LOCAL_TICK_MINUTES` (1), `syncCadence()`, `cronTriggerHourWib()` (returns `8` for the current schedule), `formatCadence()`. This file's own docstring: "the single source of truth for how often auto-sync can actually run" — the new `jiraSyncDue()` belongs here.
- `src/lib/performance/scheduler.ts:29-49` (`runScheduledSyncIfDue`): today reads `performance.auto_sync_interval_minutes` and `performance.last_sync_at`, compares elapsed minutes, calls `runIncrementalJiraSync(null)` if due. This is what Task 2 rewrites.
- `src/lib/performance/digest.ts:83-93`: `weekdayJakarta` (1=Mon..7=Sun) and `hourJakarta` (0-23) are `function`, not `export function` — private to this file today. `digest.ts:122-137` (`digestDue`) is the exact pattern to mirror: pure function, `(now, cfg, triggerHourWib) => {due:true} | {due:false, reason}`, with a reason enum.
- `src/lib/settings.ts:13`: `"performance.auto_sync_interval_minutes": 1440` — the setting this plan supersedes (kept, not read after Task 2).
- `src/components/GeneralSettingsForm.tsx:214`: the field entry to remove — `{ key: "performance.auto_sync_interval_minutes", label: "Auto-sync interval (minutes, 0 = off)", type: "number", ... }`, inside the `"Data source"` group (`tab: "General"`).
- `src/components/GeneralSettingsForm.tsx:600-602`: `setValue(key, value)` — `setValues((v) => ({ ...v, [key]: value }))`. Every setting, generic or custom-rendered, goes through this and rides along on the existing single `handleSave()` → `POST /api/settings/config`.
- `src/components/GeneralSettingsForm.tsx:758-869`: the generic field-list renderer (boolean/select/number/text/list/multiline-list/picker types) — not being extended; the new UI is a separate custom block, following the precedent at `GeneralSettingsForm.tsx:955-1020` (the `group.title === "Source control integration"` custom block housing the "Sync source-control activity now" button) placed the same way after `group.fields.map(...)` closes.
- No `scheduler.test.ts` exists today — `syncSchedule.test.ts` carries the test weight for scheduling logic; `scheduler.ts`'s glue functions are exercised only indirectly. This plan follows that convention: full tests on `jiraSyncDue`, none needed on the `scheduler.ts` wiring itself.

---

### Task 1: `jiraSyncDue()` scheduling logic, with full test coverage

**Files:**
- Modify: `src/lib/performance/digest.ts:83` and `:89` (export the two helpers)
- Modify: `src/lib/settings.ts:13` (new setting keys, added directly after the existing `auto_sync_interval_minutes` line)
- Modify: `src/lib/performance/syncSchedule.ts` (new types + `jiraSyncDue` function, appended at the end of the file)
- Test: `src/lib/performance/syncSchedule.test.ts` (new `describe("jiraSyncDue")` block, appended at the end)

**Interfaces:**
- Consumes: `localDateStr` from `./dates` (already imported pattern elsewhere in this codebase), `weekdayJakarta`/`hourJakarta` from `./digest` (newly exported by this task).
- Produces (for Task 2 and Task 3 to import):
  - `export type JiraSyncFrequency = "daily" | "weekly" | "monthly" | "custom";`
  - `export type JiraSyncScheduleConfig = { enabled: boolean; frequency: JiraSyncFrequency; weekdays: number[]; customDays: number; hour: number };`
  - `export type JiraSyncDueReason = "disabled" | "wrong_hour" | "wrong_day" | "too_soon" | "already_synced_today";`
  - `export type JiraSyncDueResult = { due: true } | { due: false; reason: JiraSyncDueReason };`
  - `export function jiraSyncDue(now: Date, cfg: JiraSyncScheduleConfig, lastSyncAt: string | null, triggerHourWib: number | null): JiraSyncDueResult`

- [ ] **Step 1: Export the two Jakarta helpers `syncSchedule.ts` needs**

In `src/lib/performance/digest.ts`, change line 83 from:
```ts
function weekdayJakarta(now: Date): number {
```
to:
```ts
export function weekdayJakarta(now: Date): number {
```
and line 89 from:
```ts
function hourJakarta(now: Date): number {
```
to:
```ts
export function hourJakarta(now: Date): number {
```

- [ ] **Step 2: Run the existing suite to confirm this export-only change breaks nothing**

Run: `npx vitest run src/lib/performance/digest.test.ts`
Expected: same pass count as before this step (exporting a previously-private function changes nothing about its behavior).

- [ ] **Step 3: Add the new setting keys**

In `src/lib/settings.ts`, immediately after the existing line 13 (`"performance.auto_sync_interval_minutes": 1440, // ...`), add:

```ts
  // Jira sync schedule (replaces auto_sync_interval_minutes as of the
  // schedule UI — that key stays in settings for any already-stored value,
  // but nothing reads it anymore; see JiraSyncScheduleCard.tsx for the
  // one-time hint that surfaces a customized old value to the admin).
  "performance.auto_sync_enabled": true,
  "performance.auto_sync_frequency": "daily", // "daily" | "weekly" | "monthly" | "custom"
  "performance.auto_sync_weekdays": [1, 2, 3, 4, 5], // 1=Mon..7=Sun (ISO), used when frequency="weekly"
  "performance.auto_sync_custom_days": 3, // used when frequency="custom"
  "performance.auto_sync_hour": 8, // 0-23 WIB — must equal cronTriggerHourWib() by default, same reasoning as performance.digest.hour
```

- [ ] **Step 4: Write the failing tests for `jiraSyncDue`**

Append to `src/lib/performance/syncSchedule.test.ts` (add this import at the top of the file, alongside the existing `syncSchedule` imports):

```ts
import { jiraSyncDue, type JiraSyncScheduleConfig } from "@/lib/performance/syncSchedule";
```

Then append this describe block at the end of the file:

```ts
describe("jiraSyncDue", () => {
  const base: JiraSyncScheduleConfig = {
    enabled: true,
    frequency: "daily",
    weekdays: [1, 2, 3, 4, 5],
    customDays: 3,
    hour: 8,
  };
  // A Tuesday, 08:xx WIB (01:xx UTC) — matches the Hobby cron's actual fire time.
  const tuesday0801Wib = new Date("2026-08-25T01:01:00.000Z");

  it("is never due when disabled, regardless of everything else", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, enabled: false }, null, 8)).toEqual({
      due: false,
      reason: "disabled",
    });
  });

  it("daily: due on every trigger once enabled, no prior sync", () => {
    expect(jiraSyncDue(tuesday0801Wib, base, null, 8)).toEqual({ due: true });
  });

  it("daily: not due again the same Jakarta calendar day", () => {
    const lastSyncAt = "2026-08-25T00:30:00.000Z"; // same WIB day (07:30 WIB)
    expect(jiraSyncDue(tuesday0801Wib, base, lastSyncAt, 8)).toEqual({
      due: false,
      reason: "already_synced_today",
    });
  });

  it("daily: due again the next Jakarta calendar day", () => {
    const lastSyncAt = "2026-08-23T20:00:00.000Z"; // 2026-08-24 03:00 WIB — the day before
    expect(jiraSyncDue(tuesday0801Wib, base, lastSyncAt, 8)).toEqual({ due: true });
  });

  it("weekly: not due on a day outside the selected weekdays", () => {
    // Tuesday = weekday 2; select only Mon/Wed/Fri.
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 3, 5] };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null, 8)).toEqual({ due: false, reason: "wrong_day" });
  });

  it("weekly: due on a selected weekday", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 2, 3, 4, 5] };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null, 8)).toEqual({ due: true });
  });

  it("weekly: not due twice on the same selected day", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "weekly", weekdays: [1, 2, 3, 4, 5] };
    const lastSyncAt = "2026-08-25T00:30:00.000Z"; // same WIB day
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt, 8)).toEqual({
      due: false,
      reason: "already_synced_today",
    });
  });

  it("monthly: not due before 30 days have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "monthly" };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 10 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt, 8)).toEqual({ due: false, reason: "too_soon" });
  });

  it("monthly: due once 30+ days have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "monthly" };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 31 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt, 8)).toEqual({ due: true });
  });

  it("custom: not due before customDays have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 5 };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 3 * 86_400_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt, 8)).toEqual({ due: false, reason: "too_soon" });
  });

  it("custom: due once customDays have elapsed", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 5 };
    const lastSyncAt = new Date(tuesday0801Wib.getTime() - 5 * 86_400_000 - 60_000).toISOString();
    expect(jiraSyncDue(tuesday0801Wib, cfg, lastSyncAt, 8)).toEqual({ due: true });
  });

  it("custom: never synced yet is always due", () => {
    const cfg: JiraSyncScheduleConfig = { ...base, frequency: "custom", customDays: 30 };
    expect(jiraSyncDue(tuesday0801Wib, cfg, null, 8)).toEqual({ due: true });
  });

  // Mirrors digestDue's rule exactly (digest.ts:130): the configured hour is
  // only a skip reason when the trigger itself is sub-daily (Pro-tier hourly
  // cron, or the local dev ticker). On the Hobby daily cron, whatever hour it
  // actually fires at is when the sync happens — the setting doesn't block it.
  it("sub-daily trigger (local ticker): wrong hour blocks the sync", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, hour: 14 }, null, null)).toEqual({
      due: false,
      reason: "wrong_hour",
    });
  });

  it("sub-daily trigger (local ticker): matching hour is due", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, hour: 8 }, null, null)).toEqual({ due: true });
  });

  it("once-daily trigger (Hobby cron): configured hour never blocks, whatever it is", () => {
    expect(jiraSyncDue(tuesday0801Wib, { ...base, hour: 14 }, null, 8)).toEqual({ due: true });
  });
});
```

- [ ] **Step 5: Run the tests to verify they fail**

Run: `npx vitest run src/lib/performance/syncSchedule.test.ts`
Expected: FAIL — `jiraSyncDue` is not exported from `@/lib/performance/syncSchedule` (module has no export named `jiraSyncDue`).

- [ ] **Step 6: Implement `jiraSyncDue`**

Append to the end of `src/lib/performance/syncSchedule.ts`:

```ts
import { localDateStr } from "./dates";
import { hourJakarta, weekdayJakarta } from "./digest";

const DAY_MS = 86_400_000;

export type JiraSyncFrequency = "daily" | "weekly" | "monthly" | "custom";

export type JiraSyncScheduleConfig = {
  enabled: boolean;
  frequency: JiraSyncFrequency;
  /** 1=Mon..7=Sun (ISO weekday), used when frequency === "weekly". */
  weekdays: number[];
  /** Used when frequency === "custom". */
  customDays: number;
  /** 0-23, Jakarta wall clock. Only enforced when the trigger is sub-daily
   *  (triggerHourWib === null) — see the comment on the check below. */
  hour: number;
};

export type JiraSyncDueReason =
  | "disabled"
  | "wrong_hour"
  | "wrong_day"
  | "too_soon"
  | "already_synced_today";

export type JiraSyncDueResult = { due: true } | { due: false; reason: JiraSyncDueReason };

/**
 * Whether the Jira sync should run on this trigger tick.
 *
 * Same model as `digestDue` (digest.ts) — the once-daily Hobby cron is a
 * floor, not a target: a configured hour that doesn't match the actual
 * trigger hour is not a reason to skip forever (the sync happens at
 * whatever hour the trigger fires), so `hour` is only enforced when the
 * trigger itself is sub-daily (`triggerHourWib === null`: the local dev
 * ticker, or a future Pro-tier hourly cron).
 */
export function jiraSyncDue(
  now: Date,
  cfg: JiraSyncScheduleConfig,
  lastSyncAt: string | null,
  triggerHourWib: number | null
): JiraSyncDueResult {
  if (!cfg.enabled) return { due: false, reason: "disabled" };
  if (triggerHourWib === null && hourJakarta(now) !== cfg.hour) {
    return { due: false, reason: "wrong_hour" };
  }

  const lastMs = lastSyncAt ? new Date(lastSyncAt).getTime() : null;
  const daysSinceLast = lastMs === null ? Infinity : (now.getTime() - lastMs) / DAY_MS;
  const syncedToday = lastMs !== null && localDateStr(new Date(lastMs)) === localDateStr(now);

  if (cfg.frequency === "daily") {
    if (syncedToday) return { due: false, reason: "already_synced_today" };
    return { due: true };
  }
  if (cfg.frequency === "weekly") {
    if (!cfg.weekdays.includes(weekdayJakarta(now))) return { due: false, reason: "wrong_day" };
    if (syncedToday) return { due: false, reason: "already_synced_today" };
    return { due: true };
  }
  if (cfg.frequency === "monthly") {
    if (daysSinceLast < 30) return { due: false, reason: "too_soon" };
    return { due: true };
  }
  // custom
  if (daysSinceLast < Math.max(1, cfg.customDays)) return { due: false, reason: "too_soon" };
  return { due: true };
}
```

Verified: `localDateStr` (`dates.ts:33-35`) is already Jakarta-aware — `d.toLocaleDateString("en-CA", { timeZone: APP_TIMEZONE })` where `APP_TIMEZONE = process.env.APP_TIMEZONE ?? "Asia/Jakarta"`, the identical env-var pattern `digest.ts` uses for `hourJakarta`/`weekdayJakarta`. The `syncedToday` comparison above is correct as written — no substitution needed.

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run src/lib/performance/syncSchedule.test.ts`
Expected: PASS, all tests in the file (existing + new `jiraSyncDue` block).

- [ ] **Step 8: Full type-check and suite**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

Run: `npx vitest run`
Expected: same pass count as the pre-existing baseline plus the new tests from this task (474 + however many `jiraSyncDue` tests were added; do not worry about the 3 pre-existing `loadTeamRowsCached.test.ts` flakes if they appear — known, unrelated, documented in `docs/egress-audit-2026-08-25.md`).

- [ ] **Step 9: Lint and commit**

Run: `npx eslint src/lib/performance/digest.ts src/lib/settings.ts src/lib/performance/syncSchedule.ts src/lib/performance/syncSchedule.test.ts`
Expected: no output.

```bash
git add src/lib/performance/digest.ts src/lib/settings.ts src/lib/performance/syncSchedule.ts src/lib/performance/syncSchedule.test.ts
git commit -m "Add jiraSyncDue scheduling logic and its settings keys"
```

---

### Task 2: Wire `scheduler.ts` to the new gate

**Files:**
- Modify: `src/lib/performance/scheduler.ts:29-49` (`runScheduledSyncIfDue`)

**Interfaces:**
- Consumes: `jiraSyncDue`, `JiraSyncScheduleConfig`, `cronTriggerHourWib` from `./syncSchedule` (Task 1's exports).
- Produces: `runScheduledSyncIfDue()`'s public shape (`ScheduledSyncOutcome`) is unchanged — Task 3's UI does not call this directly, and nothing outside `scheduler.ts` needs to change.

- [ ] **Step 1: Replace the interval-based gate with `jiraSyncDue`**

In `src/lib/performance/scheduler.ts`, replace lines 29-49 (the full body of `runScheduledSyncIfDue`, from the JSDoc comment through the closing `}`) with:

```ts
/** Run an incremental sync when due per settings; otherwise report why not. */
export async function runScheduledSyncIfDue(): Promise<ScheduledSyncOutcome> {
  const cfg: JiraSyncScheduleConfig = {
    enabled: Boolean(await getSetting<boolean>("performance.auto_sync_enabled")),
    frequency: (await getSetting<string>("performance.auto_sync_frequency")) as JiraSyncScheduleConfig["frequency"],
    weekdays: (await getSetting<number[]>("performance.auto_sync_weekdays")) ?? [],
    customDays: Number(await getSetting("performance.auto_sync_custom_days")) || 1,
    hour: Number(await getSetting("performance.auto_sync_hour")) || 0,
  };
  const lastSyncAt = await getSetting<string>("performance.last_sync_at");
  const triggerHourWib = process.env.VERCEL ? cronTriggerHourWib() : null;

  const result = jiraSyncDue(new Date(), cfg, lastSyncAt, triggerHourWib);
  if (!result.due) return { ran: false, reason: `not due (${result.reason})` };
  if (!(await getJiraCreds())) return { ran: false, reason: "Jira not configured" };

  try {
    const syncResult = await runIncrementalJiraSync(null);
    return { ran: true, reason: "synced", result: syncResult };
  } catch (error) {
    if (error instanceof JiraSyncAlreadyRunningError) {
      return { ran: false, reason: "a Jira sync is already running" };
    }
    throw error;
  }
}
```

Add the new import at the top of the file, alongside the existing `import { LOCAL_TICK_MINUTES } from "./syncSchedule";`:

```ts
import { cronTriggerHourWib, jiraSyncDue, LOCAL_TICK_MINUTES, type JiraSyncScheduleConfig } from "./syncSchedule";
```

(remove the old separate `import { LOCAL_TICK_MINUTES } from "./syncSchedule";` line — this replaces it with one combined import).

- [ ] **Step 2: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0. (This step is the real verification here — there is no `scheduler.test.ts` to run, matching this file's existing convention of being covered only through the pure functions it calls, which Task 1 already tested exhaustively.)

- [ ] **Step 3: Manual sanity check against a live dev server**

This function is exercised by the local in-process ticker every minute. With the dev server running (`preview_start` with the `performance-dev` launch config), watch the server log for one `[perf-sync] auto ... sync:` line or, if not due, confirm no crash occurs — the ticker calling `runScheduledSyncIfDue()` every minute with default settings (`auto_sync_frequency: "daily"`, `auto_sync_enabled: true`) should behave identically to the old code path (daily, no throttling surprises), since Task 1's defaults were chosen specifically to reproduce today's behavior.

- [ ] **Step 4: Full suite, lint, commit**

Run: `npx tsc --noEmit -p tsconfig.json && npx vitest run && npx eslint src/lib/performance/scheduler.ts`
Expected: tsc clean, vitest at the same baseline as Task 1 ended on, eslint clean.

```bash
git add src/lib/performance/scheduler.ts
git commit -m "Wire runScheduledSyncIfDue to the new frequency-aware jiraSyncDue gate"
```

---

### Task 3: Jira Sync Schedule UI

**Files:**
- Create: `src/components/JiraSyncScheduleCard.tsx`
- Modify: `src/components/GeneralSettingsForm.tsx:214` (remove the old field entry)
- Modify: `src/components/GeneralSettingsForm.tsx` (render the new card after the "Data source" group's fields, mirroring the `"Source control integration"` custom-block precedent at `GeneralSettingsForm.tsx:955`)

**Interfaces:**
- Consumes: `JiraSyncFrequency` type from `@/lib/performance/syncSchedule` (Task 1). `values: Record<string, unknown>`, `setValue(key, value)`, `readOnly: boolean` from `GeneralSettingsForm.tsx`'s existing state (no new props needed beyond what the component receives).
- Produces: nothing new consumed elsewhere — this is a leaf UI component.

- [ ] **Step 1: Remove the old field entry**

In `src/components/GeneralSettingsForm.tsx`, delete line 214:

```ts
      { key: "performance.auto_sync_interval_minutes", label: "Auto-sync interval (minutes, 0 = off)", type: "number", hint: "Minimum spacing between scheduled incremental syncs (pulls only issues updated since the last sync). The scheduler trigger is a floor — a value below it has no extra effect." },
```

Leave the `"Data source"` group's other fields (`performance.use_jira_table_history`, `performance.use_jira_live_jql`, `performance.use_jira_changelog_in_progress_duration`, `performance.history_retention_days`) untouched.

- [ ] **Step 2: Build the schedule card component**

Create `src/components/JiraSyncScheduleCard.tsx`:

```tsx
"use client";

import type { JiraSyncFrequency } from "@/lib/performance/syncSchedule";

const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

const SELECT_CLASS =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:bg-slate-50 disabled:text-slate-400";
const INPUT_CLASS = SELECT_CLASS;

export default function JiraSyncScheduleCard({
  values,
  onChange,
  readOnly,
}: {
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  readOnly: boolean;
}) {
  const enabled = Boolean(values["performance.auto_sync_enabled"]);
  const frequency = String(values["performance.auto_sync_frequency"] ?? "daily") as JiraSyncFrequency;
  const weekdays = Array.isArray(values["performance.auto_sync_weekdays"])
    ? (values["performance.auto_sync_weekdays"] as number[])
    : [];
  const customDays = Number(values["performance.auto_sync_custom_days"] ?? 3);
  const hour = Number(values["performance.auto_sync_hour"] ?? 8);

  // One-time visibility for an install that had customized the old setting —
  // never silently discarded, the admin sees it and can reconfigure below.
  const legacyMinutes = Number(values["performance.auto_sync_interval_minutes"]);
  const legacyIsCustomized = Number.isFinite(legacyMinutes) && legacyMinutes > 0 && legacyMinutes !== 1440;

  const toggleWeekday = (day: number) => {
    onChange(
      "performance.auto_sync_weekdays",
      weekdays.includes(day) ? weekdays.filter((d) => d !== day) : [...weekdays, day].sort()
    );
  };

  return (
    <div className="sm:col-span-2 mt-2 rounded-lg border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-800 mb-1">Jira sync schedule</h3>
      <p className="text-xs text-slate-500 mb-4">
        Controls the automatic incremental sync (pulls only issues updated since the last sync).
        A manual sync from Settings → General always works regardless of this schedule.
      </p>

      {legacyIsCustomized && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          This install previously had "Auto-sync interval" set to {legacyMinutes} minutes. That
          setting is no longer used — pick the schedule you want below.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex items-center gap-2">
          <input
            id="jira-sync-enabled"
            type="checkbox"
            disabled={readOnly}
            checked={enabled}
            onChange={(e) => onChange("performance.auto_sync_enabled", e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
          />
          <label htmlFor="jira-sync-enabled" className="text-sm text-slate-700">
            Enable automated sync
          </label>
        </div>

        <div />

        <div>
          <label htmlFor="jira-sync-frequency" className="block text-sm font-medium text-slate-700 mb-1">
            Schedule frequency
          </label>
          <select
            id="jira-sync-frequency"
            disabled={readOnly || !enabled}
            value={frequency}
            onChange={(e) => onChange("performance.auto_sync_frequency", e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="custom">Custom (every X days)</option>
          </select>
        </div>

        <div>
          <label htmlFor="jira-sync-hour" className="block text-sm font-medium text-slate-700 mb-1">
            Run time (WIB hour)
          </label>
          <select
            id="jira-sync-hour"
            disabled={readOnly || !enabled}
            value={String(hour)}
            onChange={(e) => onChange("performance.auto_sync_hour", Number(e.target.value))}
            className={SELECT_CLASS}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-400 mt-1">
            Only takes effect for a local dev server. In production the sync runs on the fixed
            daily cron window (~08:00 WIB) regardless of this setting — see the README for how to
            move to a sub-daily schedule (requires Vercel Pro).
          </p>
        </div>

        {frequency === "weekly" && (
          <div className="sm:col-span-2">
            <span className="block text-sm font-medium text-slate-700 mb-1">Run on</span>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  disabled={readOnly || !enabled}
                  onClick={() => toggleWeekday(d.value)}
                  aria-pressed={weekdays.includes(d.value)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium disabled:opacity-40 ${
                    weekdays.includes(d.value)
                      ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                      : "border-slate-300 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
            {weekdays.length === 0 && (
              <p className="text-xs text-amber-600 mt-1">
                No days selected — the schedule will never run until at least one is picked.
              </p>
            )}
          </div>
        )}

        {frequency === "custom" && (
          <div>
            <label htmlFor="jira-sync-custom-days" className="block text-sm font-medium text-slate-700 mb-1">
              Run every (days)
            </label>
            <input
              id="jira-sync-custom-days"
              type="number"
              min={1}
              disabled={readOnly || !enabled}
              value={customDays}
              onChange={(e) => onChange("performance.auto_sync_custom_days", Number(e.target.value))}
              className={INPUT_CLASS}
            />
          </div>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Wire the card into `GeneralSettingsForm.tsx`**

In `src/components/GeneralSettingsForm.tsx`, add the import near the top with the other component imports:

```ts
import JiraSyncScheduleCard from "./JiraSyncScheduleCard";
```

Then, following the exact placement pattern of the existing `group.title === "Source control integration"` block (`GeneralSettingsForm.tsx:955`), add a sibling conditional block right after `{group.fields.map((field) => { ... })}` closes for the `"Data source"` group:

```tsx
          {group.title === "Data source" && (
            <JiraSyncScheduleCard values={values} onChange={setValue} readOnly={readOnly} />
          )}
```

- [ ] **Step 4: Type-check**

Run: `npx tsc --noEmit -p tsconfig.json`
Expected: no output, exit code 0.

- [ ] **Step 5: Manual verification in the browser**

Start the dev server (`preview_start` with the `performance-dev` launch config), sign in as admin, open Settings → General:
- Confirm the old "Auto-sync interval (minutes)" field is gone.
- Confirm the new "Jira sync schedule" card renders with the enable toggle checked, frequency "Daily", hour "08:00".
- Switch frequency to "Weekly" — confirm the weekday picker appears; switch to "Custom" — confirm the "Run every (days)" field appears instead; switch back to "Daily" — confirm both disappear.
- Toggle a couple of weekdays, save (the existing "Save" button/`handleSave()`), reload the page, confirm the selections persisted.
- Set `performance.auto_sync_interval_minutes` directly in the database to something other than `1440` (e.g. via a one-off `node -e` Prisma script, matching this session's own established pattern for direct DB checks) and reload — confirm the amber legacy-value hint appears with the correct number; set it back to `1440` (or delete the row) and confirm the hint disappears.

- [ ] **Step 6: Full suite, lint, commit**

Run: `npx tsc --noEmit -p tsconfig.json && npx vitest run && npx eslint src/components/JiraSyncScheduleCard.tsx src/components/GeneralSettingsForm.tsx`
Expected: tsc clean, vitest at the same baseline Task 2 ended on (no new automated tests in this task — it's a UI-only change verified manually per this codebase's existing pattern for `GeneralSettingsForm.tsx`, which has no dedicated test file today), eslint clean.

```bash
git add src/components/JiraSyncScheduleCard.tsx src/components/GeneralSettingsForm.tsx
git commit -m "Add Jira sync schedule UI (frequency, run time, weekday picker)"
```

---

## Self-Review

**1. Spec coverage:** Enable toggle ✅ (Task 3 Step 2), Frequency dropdown Daily/Weekly/Monthly/Custom ✅ (Task 3 Step 2, driven by Task 1's `JiraSyncFrequency`), Run Time ✅ (Task 3 Step 2, with the honest production-limitation hint required by Global Constraints), day-of-week multi-select for Weekly ✅ (Task 3 Step 2), custom-every-N-days ✅ (Task 3 Step 2). Scope exclusions honored: no JQL/batch/limit controls anywhere in this plan; SCM and Confluence scheduling untouched by every task. No-silent-cadence-change requirement: Task 1's defaults reproduce today's behavior, Task 3's legacy hint surfaces any customized old value.

**2. Placeholder scan:** Every step shows complete, real code — no TBD/"add validation"/"similar to Task N". Checked.

**3. Type consistency:** `JiraSyncScheduleConfig`/`JiraSyncFrequency`/`JiraSyncDueReason`/`JiraSyncDueResult` are defined once in Task 1 and referenced by exact name in Task 2 (`scheduler.ts`'s import) and Task 3 (`JiraSyncFrequency` import in the UI component) — no renamed duplicates. Setting keys (`performance.auto_sync_enabled`, `performance.auto_sync_frequency`, `performance.auto_sync_weekdays`, `performance.auto_sync_custom_days`, `performance.auto_sync_hour`) are introduced once in Task 1 and used by the identical string literal in Task 2's `scheduler.ts` reads and Task 3's UI reads/writes — cross-checked, no drift.

**4. Timezone correctness verified, not assumed:** `localDateStr` (`dates.ts:33-35`) was read in full while finalizing this plan and confirmed Jakarta-aware (`APP_TIMEZONE = process.env.APP_TIMEZONE ?? "Asia/Jakarta"`, the same pattern `digest.ts` uses) — Task 1 Step 6's `syncedToday` check is correct as written, no open question left for the implementer.

No other gaps found. Plan is ready to execute.
