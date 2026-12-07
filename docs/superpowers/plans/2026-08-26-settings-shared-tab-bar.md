# Settings Shared Tab Bar (Fold Team Roster / User Access Into the Main Shell) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `/settings`, `/settings/squad`, and `/settings/users` feel like one continuous 6-tab settings shell (General, GitHub, Atlassian, Report, Team roster, User access) by sharing one tab-bar component across all three routes — without merging any data-fetching, state, or persistence between them.

**Architecture:** A new small `"use client"` component, `SettingsSectionTabs`, owns the visual tab row and default navigation (via `next/navigation`'s `useRouter().push`) between the three routes. `GeneralSettingsForm` gets one new prop (`canManageUsers`) to conditionally show the two new tabs, and passes an `onSelect` override so its own General/GitHub/Atlassian/Report clicks keep switching local state instead of navigating (its existing behavior, unchanged). `/settings/squad/page.tsx` and `/settings/users/page.tsx` render the same component with no override — every click just navigates. `TeamRosterTabs`, `UserAccessTabs`, and every editor component underneath them are untouched: their own inner sub-tabs (Roster/GitHub mapping, Accounts/Visibility) keep working exactly as shipped in PR #70, on their own routes, with their own `?tab=` param and their own save/persistence paths.

**Tech Stack:** Next.js App Router (`"use client"` components, `next/navigation`'s `useRouter`), React.

**Spec:** No separate spec doc — continuing from the settings-inventory analysis and its merge-candidate discussion earlier in this conversation. This plan is item 3 of that analysis ("fold these two new tabs into the main `/settings` tabbed shell"), explicitly scoped by two decisions already made:
1. **Shared tab bar, still separate routes** — not full embedding. `/settings/squad` and `/settings/users` keep their own data-fetching, state, and save logic; only the tab row is shared.
2. **Account stays separate** — `/settings/account` is reachable by every authenticated role today; the tab bar this plan builds is gated to admin/manager (`canViewGeneralSettings`) and manage_users (for the two new tabs), so folding Account in would remove password-change access for supervisor/user roles. Not attempted here.

## Global Constraints

- Nothing about `GeneralSettingsForm`'s `values` state, its single `handleSave`/"Save settings" POST, or the `GROUPS`/field-rendering system changes. The two new tabs render zero fields from that system.
- `TeamRosterTabs.tsx`, `UserAccessTabs.tsx`, `SquadRosterEditor.tsx`, `GithubRosterMapper.tsx`, `UsersManager.tsx`, `VisibilityEditor.tsx` are not modified by this plan — their inner tab state (already URL-driven per the PR #70 fix) and every `fetch("/api/settings/...")` call stay exactly as they are.
- The two new tabs ("Team roster", "User access") must only appear in the tab row on `/settings` when the visiting user has `manage_users` (mirrors today's nav-dropdown gating in `src/lib/nav.ts`) — computed server-side in `settings/page.tsx` via `hasPermission(user, "manage_users")`, passed down as a boolean prop. `/settings/squad` and `/settings/users` already 403 upstream of rendering anything if the visitor lacks `manage_users`, so by the time either page renders the tab bar the visitor is known to have it — no extra gating needed there.
- `src/lib/nav.ts` is not touched — the Settings dropdown's existing 4 entries (General settings, User access, Team roster, My account) stay exactly as PR #70 left them. This plan only adds a second way to move between the same routes, not a new route or a nav change.
- No new component tests: this composition-level change has no existing test-suite precedent to extend (unlike PR #70's `nav.ts`, nothing here is pure-function-testable). Verify via `npx tsc --noEmit`, `npm test` (confirm no regressions on the full suite), and a manual click-through in a running dev server (clicking every tab from every one of the 3 starting routes, confirming the right tab highlights and the right content shows).
- Follow the existing tab-bar visual convention exactly: `flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3` wrapper with `role="tablist"`, `rounded-lg px-4 py-2 text-sm font-medium transition-colors` buttons with `role="tab"`/`aria-selected`, active state `bg-slate-900 text-white`, inactive `text-slate-600 hover:bg-slate-100` — copied from `src/components/GeneralSettingsForm.tsx:733-748`, the same source the PR #70 shells already copied from.

---

### Task 1: Build `SettingsSectionTabs` and wire it into `GeneralSettingsForm` / `/settings`

**Files:**
- Create: `src/components/SettingsSectionTabs.tsx`
- Modify: `src/components/GeneralSettingsForm.tsx:173-186` (tab types/hints), `:487-506` (props), `:730-750` (render)
- Modify: `src/app/(authenticated)/settings/page.tsx`

**Interfaces:**
- Produces: `SettingsSectionTabs` — default export, props `{ sections?: SettingsSection[]; active: SettingsSection | null; onSelect?: (section: SettingsSection) => boolean | void }`, and the exported type `SettingsSection = "General" | "GitHub" | "Atlassian" | "Report" | "Team roster" | "User access"`. `onSelect` returning `true` skips the component's own default navigation (the section was handled locally by the caller); returning `false`/`undefined` falls through to `router.push()` against a fixed section→route table (`General`/`GitHub`/`Atlassian`/`Report` → `/settings`, `Team roster` → `/settings/squad`, `User access` → `/settings/users`).
- Consumes (Task 2): the same `SettingsSectionTabs` component and `SettingsSection` type, imported unchanged from `src/components/SettingsSectionTabs.tsx`.

- [ ] **Step 1: Create the shared tab-bar component**

Write `src/components/SettingsSectionTabs.tsx`:

```tsx
"use client";

import { useRouter } from "next/navigation";

export type SettingsSection = "General" | "GitHub" | "Atlassian" | "Report" | "Team roster" | "User access";

const ALL_SECTIONS: SettingsSection[] = [
  "General",
  "GitHub",
  "Atlassian",
  "Report",
  "Team roster",
  "User access",
];

const SECTION_HREF: Record<SettingsSection, string> = {
  General: "/settings",
  GitHub: "/settings",
  Atlassian: "/settings",
  Report: "/settings",
  "Team roster": "/settings/squad",
  "User access": "/settings/users",
};

export default function SettingsSectionTabs({
  sections = ALL_SECTIONS,
  active,
  onSelect,
}: {
  sections?: SettingsSection[];
  active: SettingsSection | null;
  /**
   * Called before the default navigation. Return true to handle the click
   * yourself (e.g. switch local tab state without leaving the page) and
   * skip navigating; return false/undefined to fall through to the
   * default router.push against SECTION_HREF.
   */
  onSelect?: (section: SettingsSection) => boolean | void;
}) {
  const router = useRouter();

  function handleClick(section: SettingsSection) {
    if (onSelect?.(section)) return;
    router.push(SECTION_HREF[section]);
  }

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3" role="tablist">
      {sections.map((s) => (
        <button
          key={s}
          type="button"
          role="tab"
          aria-selected={active === s}
          onClick={() => handleClick(s)}
          className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            active === s ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          {s}
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: Wire it into `GeneralSettingsForm`**

In `src/components/GeneralSettingsForm.tsx`, add the import near the top (after the existing `JiraSyncScheduleCard` import at line 5):

```ts
import SettingsSectionTabs, { type SettingsSection } from "./SettingsSectionTabs";
```

Add `canManageUsers` to the `Props` type (`src/components/GeneralSettingsForm.tsx:7-19`) — insert after the existing `readOnly: boolean;` line:

```ts
  canManageUsers: boolean;
```

Add it to the destructured props in the component signature (`src/components/GeneralSettingsForm.tsx:487-495`) — insert `canManageUsers,` after `readOnly,`:

```ts
export default function GeneralSettingsForm({
  settings,
  readOnly,
  canManageUsers,
  secretsSaved,
  onVercel,
  atlassianTools,
  projectOptions = [],
  issueTypeOptions = [],
}: Props) {
```

Just before the `return (` in the component body (right after the existing `handleDisconnectGithubOauth` function, before line 730), add:

```ts
  const sections: SettingsSection[] = canManageUsers
    ? [...TABS, "Team roster", "User access"]
    : [...TABS];

  function handleSectionSelect(section: SettingsSection): boolean {
    if (section === "General" || section === "GitHub" || section === "Atlassian" || section === "Report") {
      setTab(section);
      return true;
    }
    return false;
  }
```

Replace the existing tab-bar block (`src/components/GeneralSettingsForm.tsx:732-750`, the `<div className="bg-white rounded-xl shadow-sm px-4 pt-3 pb-4">...</div>` wrapper that currently contains the manual `{TABS.map(...)}` button loop) with:

```tsx
      <div className="bg-white rounded-xl shadow-sm px-4 pt-3 pb-4">
        <SettingsSectionTabs sections={sections} active={tab} onSelect={handleSectionSelect} />
        <p className="text-xs text-slate-500 mt-3">{TAB_HINT[tab]}</p>
      </div>
```

(This removes the old inline `role="tablist"` button loop entirely — `SettingsSectionTabs` now owns that markup. `TAB_HINT[tab]` still works unchanged since `tab`'s type stays the 4-member `Tab`, never becoming `"Team roster"`/`"User access"` — `handleSectionSelect` only ever calls `setTab` for the original 4 values.)

- [ ] **Step 3: Pass `canManageUsers` from the settings page**

In `src/app/(authenticated)/settings/page.tsx`, after the existing `const isAdmin = user.role === "admin";` line, add:

```ts
  const canManageUsers = hasPermission(user, "manage_users");
```

Then add `canManageUsers={canManageUsers}` to the `<GeneralSettingsForm ...>` call (alongside the existing `readOnly={...}` prop).

- [ ] **Step 4: Type-check and build**

Run: `npx tsc --noEmit`
Expected: no new errors

Run: `npm run build`
Expected: build succeeds

- [ ] **Step 5: Manual verification**

Start the dev server as an admin user:
1. Open `/settings` — confirm all 6 tabs render (General, GitHub, Atlassian, Report, Team roster, User access), with "General" active by default, same visual style as before.
2. Click through General/GitHub/Atlassian/Report — confirm they still switch content in place with no navigation (URL stays `/settings`), exactly as before this change.
3. Click "Team roster" — confirm the browser navigates to `/settings/squad`.
4. Click "User access" — confirm the browser navigates to `/settings/users`.
5. Log in (or switch role) as a `manager` — confirm `/settings` shows only 4 tabs (General, GitHub, Atlassian, Report), no Team roster / User access, matching that role's existing lack of `manage_users`.

- [ ] **Step 6: Commit**

```bash
git add src/components/SettingsSectionTabs.tsx src/components/GeneralSettingsForm.tsx "src/app/(authenticated)/settings/page.tsx"
git commit -m "feat: add shared settings tab bar, fold Team roster/User access tabs into /settings"
```

---

### Task 2: Wire the shared tab bar into `/settings/squad` and `/settings/users`

**Files:**
- Modify: `src/app/(authenticated)/settings/squad/page.tsx`
- Modify: `src/app/(authenticated)/settings/users/page.tsx`

**Interfaces:**
- Consumes: `SettingsSectionTabs` default export and `SettingsSection` type from `src/components/SettingsSectionTabs.tsx` (Task 1's output) — used here with no `onSelect` override, so every click uses the component's default `router.push` navigation.

- [ ] **Step 1: Add the tab bar to the Team roster page**

In `src/app/(authenticated)/settings/squad/page.tsx`, add the import:

```ts
import SettingsSectionTabs from "@/components/SettingsSectionTabs";
```

Insert `<SettingsSectionTabs active="Team roster" />` as the first child inside the returned `<div className="space-y-6">`, immediately before the existing `<div>` that holds the `<h1>`/`<p>`:

```tsx
  return (
    <div className="space-y-6">
      <SettingsSectionTabs active="Team roster" />
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Team roster</h1>
        ...
```

(Leave everything else in the file — the permission check, the data fetching, the `<TeamRosterTabs .../>` render — exactly as it is.)

- [ ] **Step 2: Add the tab bar to the User access page**

In `src/app/(authenticated)/settings/users/page.tsx`, add the import:

```ts
import SettingsSectionTabs from "@/components/SettingsSectionTabs";
```

Insert `<SettingsSectionTabs active="User access" />` as the first child inside the returned `<div className="space-y-6">`, immediately before the existing `<div>` that holds the `<h1>`/`<p>`:

```tsx
  return (
    <div className="space-y-6">
      <SettingsSectionTabs active="User access" />
      <div>
        <h1 className="text-xl font-semibold text-slate-900">User access</h1>
        ...
```

(Leave everything else in the file exactly as it is.)

- [ ] **Step 3: Type-check and build**

Run: `npx tsc --noEmit`
Expected: no new errors

Run: `npm run build`
Expected: build succeeds

- [ ] **Step 4: Manual verification**

As an admin user:
1. Open `/settings/squad` — confirm the same 6-tab bar now appears above the "Team roster" heading, with "Team roster" shown active.
2. Click "General" (or GitHub/Atlassian/Report) — confirm it navigates to `/settings` and lands on the General tab (default).
3. Click "User access" — confirm it navigates to `/settings/users`, where the tab bar now shows "User access" active.
4. From `/settings/users`, click "Team roster" — confirm it navigates back to `/settings/squad`.
5. Confirm the existing inner tabs on both pages (Roster/GitHub mapping on Team roster; Accounts/Visibility on User access) still work exactly as they did after PR #70 — click into GitHub mapping, confirm the outer bar still shows "Team roster" active (only the inner sub-tab changed), confirm a save on one inner tab and a switch to the other inner tab and back still shows the fresh data (the fix from PR #70's final review is unaffected by this change, since none of `TeamRosterTabs.tsx`/`UserAccessTabs.tsx` was touched).
6. Confirm `npm test` still passes in full (no regressions) — this task changes no testable pure logic, so the count should match Task 1's baseline.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(authenticated)/settings/squad/page.tsx" "src/app/(authenticated)/settings/users/page.tsx"
git commit -m "feat: add shared settings tab bar to Team roster and User access pages"
```

---

## Self-Review

**Spec coverage:** Both decisions from the scoping conversation (shared tab bar with separate routes; Account excluded) are reflected — Task 1 and Task 2 together cover all three routes that need the shared tab bar, and no task touches `/settings/account`.

**Placeholder scan:** No TBD/TODO markers; every step has real code.

**Type consistency:** `SettingsSection` is defined once in Task 1 and imported unchanged in Task 2. `GeneralSettingsForm`'s `handleSectionSelect` returns `boolean` (not `boolean | void`) for its 4 real branches and implicitly `boolean` via the final `return false`, matching `SettingsSectionTabs`'s `onSelect?: (section: SettingsSection) => boolean | void` signature. `sections` in `GeneralSettingsForm` is typed `SettingsSection[]`, a superset of the existing `Tab` (`TABS` spread plus two literals), so `[...TABS, "Team roster", "User access"]` and `[...TABS]` both type-check against it without a cast.
