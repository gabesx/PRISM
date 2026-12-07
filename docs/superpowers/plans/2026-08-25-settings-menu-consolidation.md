# Settings Menu Consolidation (Team Roster + User Access) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge two pairs of settings pages that already edit the same underlying data — Squad roster + GitHub mapping, and Users + Visibility — into two tabbed pages, cutting 4 routes down to 2 without changing any persistence behavior.

**Architecture:** Each merge adds one small `"use client"` tab-shell component that switches between the two existing, unmodified editor components (`SquadRosterEditor`/`GithubRosterMapper` and `UsersManager`/`VisibilityEditor`). The server page fetches the union of data both editors need and passes it down. The two old routes collapse into one each; the routes that disappear (`/settings/github-roster`, `/settings/performance-visibility`) become one-line redirects so no bookmark or external link 404s. Persistence, permissions, and business logic are untouched — this is a pure navigation/composition change.

**Tech Stack:** Next.js App Router (`"use client"` components, `next/navigation`), React `useState`/`useSearchParams`, existing Prisma queries (unchanged), Vitest.

**Spec:** No separate spec doc — this plan is scoped directly from the settings-inventory analysis done in this conversation (grouped by `SETTING_DEFAULTS` prefix and current page/route). The two merges below are exactly items 1 and 2 confirmed by the user; a third candidate (folding these into the main `/settings` tabbed shell, or folding in the Account page) was explicitly identified as higher-risk and is **out of scope** for this plan.

## Global Constraints

- Every persistence call (`fetch("/api/settings/...")`) inside `SquadRosterEditor`, `GithubRosterMapper`, `UsersManager`, `VisibilityEditor` stays byte-for-byte unchanged. Do not touch any API route under `src/app/api/settings/**`.
- Permission gating stays `hasPermission(user, "manage_users")` for both merged pages (admin-only by base role today) — do not weaken or change this check.
- Both new tab-shell components must read an optional `?tab=` query param so the redirect targets land on the right tab (`?tab=github` → GitHub mapping tab; `?tab=visibility` → Visibility tab). Follow the existing `useSearchParams()` + `<Suspense>` pattern already used in `src/app/login/page.tsx` — a component calling `useSearchParams()` must be wrapped in `<Suspense>` by its exporting default component, exactly as `LoginPage` wraps `LoginForm`.
- Tab-bar markup should visually match the existing tab bar in `src/components/GeneralSettingsForm.tsx:733-748` (same classes: `rounded-lg px-4 py-2 text-sm font-medium`, `bg-slate-900 text-white` active state) for UI consistency — copy the pattern, do not import/share a component with it (only 2 new call sites; a shared abstraction is not warranted).
- No new component tests: this codebase has no existing component-level tests for any of the four editor components being wired together, or for `GeneralSettingsForm`/`BackfillCard` (the established pattern for this kind of page-composition change). The only real unit-testable logic touched is `buildNav` in `src/lib/nav.ts`, which already has a test — update it with TDD. Verify the rest via `npx tsc --noEmit`, `npm run build`, and a manual dev-server check (both tabs render, both save flows still work, both redirects land on the right tab).
- Never run `prisma migrate reset` or `--force-reset` — this plan makes no schema changes, so no migration step is needed at all.

---

### Task 1: Merge Squad Roster + GitHub Mapping into "Team Roster"

**Files:**
- Modify: `src/components/SquadRosterEditor.tsx:25-29` (export its Props type)
- Create: `src/components/TeamRosterTabs.tsx`
- Modify: `src/app/(authenticated)/settings/squad/page.tsx` (full rewrite)
- Modify: `src/app/(authenticated)/settings/github-roster/page.tsx` (full rewrite → redirect)
- Modify: `src/lib/nav.ts:64-75`
- Modify: `src/lib/nav.test.ts` (TDD)
- Modify: `src/components/performance/GithubDashboardView.tsx:253-254`
- Modify: `src/components/GithubRosterMapper.tsx:363,619` (label polish only)

**Interfaces:**
- Consumes: `SquadRosterEditor` (unchanged component, `src/components/SquadRosterEditor.tsx`), `GithubRosterMapper` (unchanged, takes no props, self-fetches via `/api/settings/github-roster`).
- Produces: `TeamRosterTabs` — default export, props `{ initialMembers, jiraUsers, jiraConfigured }` (same shape `SquadRosterEditor` already takes), consumed by `squad/page.tsx`.

- [ ] **Step 1: Write the failing nav test**

Replace the full contents of `src/lib/nav.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildNav } from "@/lib/nav";

describe("buildNav", () => {
  it("shows Team roster (roster + GitHub mapping merged) to user managers", () => {
    const settings = buildNav("admin", true).find((group) => group.id === "settings");

    expect(settings?.items).toContainEqual({
      label: "Team roster",
      href: "/settings/squad",
      hint: "Squad membership & GitHub links",
    });
    expect(settings?.items.some((item) => item.href === "/settings/github-roster")).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: FAIL — no item with label "Team roster" (nav.ts still has separate "Squad roster" / "GitHub mapping" entries)

- [ ] **Step 3: Update nav.ts**

In `src/lib/nav.ts`, replace:

```ts
  if (canManageUsers) {
    settingsItems.push(
      { label: "Users", href: "/settings/users", hint: "App accounts & roles" },
      { label: "Squad roster", href: "/settings/squad", hint: "Squad membership" },
      { label: "GitHub mapping", href: "/settings/github-roster", hint: "Link GitHub logins" },
      {
        label: "Visibility",
        href: "/settings/performance-visibility",
        hint: "Who sees whom",
      }
    );
  }
```

with:

```ts
  if (canManageUsers) {
    settingsItems.push(
      { label: "Users", href: "/settings/users", hint: "App accounts & roles" },
      { label: "Team roster", href: "/settings/squad", hint: "Squad membership & GitHub links" }
    );
  }
```

(Task 2 below changes the "Users" entry further — leave it as-is here.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: PASS

- [ ] **Step 5: Export SquadRosterEditor's prop type**

In `src/components/SquadRosterEditor.tsx`, change:

```ts
type Props = {
  initialMembers: Member[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};
```

to:

```ts
export type SquadRosterEditorProps = {
  initialMembers: Member[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};
```

And update its one use site further down in the same file:

```ts
export default function SquadRosterEditor({ initialMembers, jiraUsers, jiraConfigured }: Props) {
```

to:

```ts
export default function SquadRosterEditor({ initialMembers, jiraUsers, jiraConfigured }: SquadRosterEditorProps) {
```

- [ ] **Step 6: Create the tab shell**

Write `src/components/TeamRosterTabs.tsx`:

```tsx
"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import SquadRosterEditor, { type SquadRosterEditorProps } from "./SquadRosterEditor";
import GithubRosterMapper from "./GithubRosterMapper";

const TABS = ["Roster", "GitHub mapping"] as const;
type Tab = (typeof TABS)[number];

function TeamRosterTabsInner(props: SquadRosterEditorProps) {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<Tab>(searchParams.get("tab") === "github" ? "GitHub mapping" : "Roster");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === t ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Roster" ? <SquadRosterEditor {...props} /> : <GithubRosterMapper />}
    </div>
  );
}

export default function TeamRosterTabs(props: SquadRosterEditorProps) {
  return (
    <Suspense>
      <TeamRosterTabsInner {...props} />
    </Suspense>
  );
}
```

- [ ] **Step 7: Wire the tab shell into the squad route**

Replace the full contents of `src/app/(authenticated)/settings/squad/page.tsx`:

```tsx
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { getJiraCreds } from "@/lib/performance/jira";
import TeamRosterTabs from "@/components/TeamRosterTabs";

export const dynamic = "force-dynamic";

export default async function SquadRosterPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_users")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Managing the team roster requires the <code>manage_users</code> permission.
        </p>
      </div>
    );
  }

  const [members, jiraUsers, fullAccessPool, jiraCreds] = await Promise.all([
    prisma.squadRosterMember.findMany({ orderBy: { name: "asc" } }),
    prisma.jiraUser.findMany({
      where: { deletedAt: null, isActive: true },
      select: { id: true, name: true, jiraAccountId: true, email: true, role: true, tribe: true, squad: true },
      orderBy: { name: "asc" },
    }),
    getSetting<string>("performance.full_access_pool"),
    getJiraCreds(),
  ]);
  const jiraConfigured = jiraCreds !== null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Team roster</h1>
        <p className="text-sm text-slate-500 mt-1">
          Maps people to squad divisions (PRD §6.3 — drives QA membership and division-scoped
          visibility), defines who the <code>squad</code> full-access pool contains (§2.4), and
          links GitHub logins to the same roster members. Current pool mode:{" "}
          <strong>{fullAccessPool}</strong>
          {fullAccessPool === "squad" && members.length === 0 && (
            <span className="text-amber-600"> — roster empty, so access is unrestricted.</span>
          )}
        </p>
      </div>
      <TeamRosterTabs
        initialMembers={members.map((m) => ({
          id: m.id,
          name: m.name,
          jiraAccountId: m.jiraAccountId,
          email: m.email,
          division: m.division,
          tribe: m.tribe,
          squad: m.squad,
        }))}
        jiraUsers={jiraUsers}
        jiraConfigured={jiraConfigured}
      />
    </div>
  );
}
```

- [ ] **Step 8: Turn the old GitHub mapping route into a redirect**

Replace the full contents of `src/app/(authenticated)/settings/github-roster/page.tsx`:

```tsx
import { redirect } from "next/navigation";

export default function GithubRosterPage() {
  redirect("/settings/squad?tab=github");
}
```

(No permission check needed here — `/settings/squad` re-checks `manage_users` itself, so an unauthorized visitor still ends up on the same 403 they'd have seen before.)

- [ ] **Step 9: Update the cross-link from the GitHub dashboard**

In `src/components/performance/GithubDashboardView.tsx`, change:

```tsx
              <Link
                href="/settings/github-roster"
```

to:

```tsx
              <Link
                href="/settings/squad?tab=github"
```

- [ ] **Step 10: Polish the in-page "Squad roster" labels to "Team roster"**

In `src/components/GithubRosterMapper.tsx`, there are two links reading `Squad roster` and pointing at `/settings/squad` (around lines 363 and 619 in the current file — search for `Squad roster` if line numbers have drifted). Update the visible label text from `Squad roster` to `Team roster` in both places (the `href="/settings/squad"` itself needs no change). This is cosmetic consistency only — skip if the exact wording can't be located cleanly, it does not block the merge.

- [ ] **Step 11: Type-check and build**

Run: `npx tsc --noEmit`
Expected: no new errors

Run: `npm run build`
Expected: build succeeds

- [ ] **Step 12: Manual verification**

Start the dev server and, as an admin user:
1. Open `/settings/squad` — confirm the page title reads "Team roster" and two tabs appear: "Roster" and "GitHub mapping".
2. Confirm the "Roster" tab renders the same squad roster table as before.
3. Click "GitHub mapping" — confirm `GithubRosterMapper` loads (its own `/api/settings/github-roster` fetch still fires) and renders identically to how it did at the old route.
4. Navigate to `/settings/github-roster` directly — confirm it redirects to `/settings/squad?tab=github` and lands on the GitHub mapping tab.
5. From the GitHub dashboard's "Fix in GitHub mapping" link (where GitHub coverage warnings show), confirm it lands on the GitHub mapping tab.
6. Confirm the nav dropdown under Settings now shows one "Team roster" entry, no separate "GitHub mapping" entry.

- [ ] **Step 13: Commit**

```bash
git add src/lib/nav.ts src/lib/nav.test.ts src/components/SquadRosterEditor.tsx src/components/TeamRosterTabs.tsx "src/app/(authenticated)/settings/squad/page.tsx" "src/app/(authenticated)/settings/github-roster/page.tsx" src/components/performance/GithubDashboardView.tsx src/components/GithubRosterMapper.tsx
git commit -m "feat: merge Squad roster and GitHub mapping into one Team roster tab"
```

---

### Task 2: Merge Users + Visibility into "User Access"

**Files:**
- Modify: `src/components/UsersManager.tsx:14-17` (export its Props type)
- Modify: `src/components/VisibilityEditor.tsx:24-30` (export its Props type)
- Create: `src/components/UserAccessTabs.tsx`
- Modify: `src/app/(authenticated)/settings/users/page.tsx` (full rewrite)
- Modify: `src/app/(authenticated)/settings/performance-visibility/page.tsx` (full rewrite → redirect)
- Modify: `src/lib/nav.ts` (the "Users" entry, from Task 1's already-updated block)

**Interfaces:**
- Consumes: `UsersManager` (unchanged), `VisibilityEditor` (unchanged, already exports `AccountRow`).
- Produces: `UserAccessTabs` — default export, props `{ users: UsersManagerProps; visibility: VisibilityEditorProps }`, consumed by `users/page.tsx`.

- [ ] **Step 1: Write the failing nav test**

Add a second test case to `src/lib/nav.test.ts` (append inside the existing `describe` block, after the Task 1 test):

```ts
  it("shows User access (users + visibility merged) to user managers", () => {
    const settings = buildNav("admin", true).find((group) => group.id === "settings");

    expect(settings?.items).toContainEqual({
      label: "User access",
      href: "/settings/users",
      hint: "Accounts, roles & visibility",
    });
    expect(settings?.items.some((item) => item.href === "/settings/performance-visibility")).toBe(
      false
    );
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: FAIL — no item with label "User access" (nav.ts still has "Users" / "Visibility" as separate entries)

- [ ] **Step 3: Update nav.ts**

In `src/lib/nav.ts`, replace (this is the block Task 1 already edited):

```ts
  if (canManageUsers) {
    settingsItems.push(
      { label: "Users", href: "/settings/users", hint: "App accounts & roles" },
      { label: "Team roster", href: "/settings/squad", hint: "Squad membership & GitHub links" }
    );
  }
```

with:

```ts
  if (canManageUsers) {
    settingsItems.push(
      { label: "User access", href: "/settings/users", hint: "Accounts, roles & visibility" },
      { label: "Team roster", href: "/settings/squad", hint: "Squad membership & GitHub links" }
    );
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/nav.test.ts`
Expected: PASS (both Task 1 and Task 2 test cases green)

- [ ] **Step 5: Export UsersManager's and VisibilityEditor's prop types**

In `src/components/UsersManager.tsx`, change:

```ts
type Props = {
  currentUserId: number;
  initialUsers: AppUser[];
};
```

to:

```ts
export type UsersManagerProps = {
  currentUserId: number;
  initialUsers: AppUser[];
};
```

and update its use site further down:

```ts
export default function UsersManager({ currentUserId, initialUsers }: Props) {
```

to:

```ts
export default function UsersManager({ currentUserId, initialUsers }: UsersManagerProps) {
```

In `src/components/VisibilityEditor.tsx`, change:

```ts
type Props = {
  accounts: AccountRow[];
  divisions: string[];
  tribes: string[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};
```

to:

```ts
export type VisibilityEditorProps = {
  accounts: AccountRow[];
  divisions: string[];
  tribes: string[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};
```

and update its use site further down:

```ts
export default function VisibilityEditor({ accounts, divisions, tribes, jiraUsers, jiraConfigured }: Props) {
```

to:

```ts
export default function VisibilityEditor({ accounts, divisions, tribes, jiraUsers, jiraConfigured }: VisibilityEditorProps) {
```

(Match whatever the actual destructured parameter list is at that line — the field list above is exhaustive per the type; do not change the destructuring itself, only the type annotation.)

- [ ] **Step 6: Create the tab shell**

Write `src/components/UserAccessTabs.tsx`:

```tsx
"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import UsersManager, { type UsersManagerProps } from "./UsersManager";
import VisibilityEditor, { type VisibilityEditorProps } from "./VisibilityEditor";

type Props = {
  users: UsersManagerProps;
  visibility: VisibilityEditorProps;
};

const TABS = ["Accounts", "Visibility"] as const;
type Tab = (typeof TABS)[number];

function UserAccessTabsInner({ users, visibility }: Props) {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<Tab>(searchParams.get("tab") === "visibility" ? "Visibility" : "Accounts");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === t ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Accounts" ? <UsersManager {...users} /> : <VisibilityEditor {...visibility} />}
    </div>
  );
}

export default function UserAccessTabs(props: Props) {
  return (
    <Suspense>
      <UserAccessTabsInner {...props} />
    </Suspense>
  );
}
```

- [ ] **Step 7: Wire the tab shell into the users route**

Replace the full contents of `src/app/(authenticated)/settings/users/page.tsx`:

```tsx
import { getCurrentUser, hasPermission, permissionsFor } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getJiraCreds } from "@/lib/performance/jira";
import UserAccessTabs from "@/components/UserAccessTabs";
import type { AccountRow } from "@/components/VisibilityEditor";

export const dynamic = "force-dynamic";

function parseScope(raw: string | null): string[] | null {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

export default async function UsersPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_users")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Managing users requires the <code>manage_users</code> permission.
        </p>
      </div>
    );
  }

  const [users, allActiveUsers, jiraUsers, roster, jiraCreds] = await Promise.all([
    prisma.user.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { deletedAt: null, isActive: true }, orderBy: { name: "asc" } }),
    prisma.jiraUser.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, jiraAccountId: true, role: true, tribe: true, squad: true },
    }),
    prisma.squadRosterMember.findMany({ select: { division: true, tribe: true } }),
    getJiraCreds(),
  ]);

  // Editable accounts = admin/supervisor/manager roles + anyone holding access_performance
  const accounts: AccountRow[] = allActiveUsers
    .filter(
      (u) =>
        ["admin", "supervisor", "manager"].includes(u.role) ||
        permissionsFor(u).includes("access_performance")
    )
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      rolesScope: parseScope(u.performanceRolesScope),
      tribesScope: parseScope(u.performanceTribesScope),
      jiraUserIdsScope: parseScope(u.performanceJiraUserIdsScope)?.map(Number) ?? null,
    }));

  const divisions = [
    ...new Set(
      [...jiraUsers.map((j) => j.role), ...roster.map((m) => m.division)].filter(
        (v): v is string => !!v
      )
    ),
  ].sort();
  const tribes = [
    ...new Set(
      [...jiraUsers.map((j) => j.tribe), ...roster.map((m) => m.tribe)].filter(
        (v): v is string => !!v
      )
    ),
  ].sort();
  const jiraConfigured = jiraCreds !== null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">User access</h1>
        <p className="text-sm text-slate-500 mt-1">
          Application accounts and roles (PRD §2.1) plus row-level performance visibility
          scopes (PRD §2.4 / §2.5). Admin/supervisor/manager get dashboard access by default;
          the <code>user</code> role needs the explicit grant. Saving a visibility scope
          invalidates the entire performance cache.
        </p>
      </div>
      <UserAccessTabs
        users={{
          currentUserId: user.id,
          initialUsers: users.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            role: u.role,
            isActive: u.isActive,
            hasPerformanceAccess: permissionsFor(u).includes("access_performance"),
          })),
        }}
        visibility={{
          accounts,
          divisions,
          tribes,
          jiraUsers: jiraUsers.map((j) => ({
            id: j.id,
            name: j.name,
            squad: j.squad,
            jiraAccountId: j.jiraAccountId,
          })),
          jiraConfigured,
        }}
      />
    </div>
  );
}
```

- [ ] **Step 8: Turn the old Visibility route into a redirect**

Replace the full contents of `src/app/(authenticated)/settings/performance-visibility/page.tsx`:

```tsx
import { redirect } from "next/navigation";

export default function PerformanceVisibilityPage() {
  redirect("/settings/users?tab=visibility");
}
```

- [ ] **Step 9: Type-check and build**

Run: `npx tsc --noEmit`
Expected: no new errors

Run: `npm run build`
Expected: build succeeds

- [ ] **Step 10: Manual verification**

Start the dev server and, as an admin user:
1. Open `/settings/users` — confirm the page title reads "User access" and two tabs appear: "Accounts" and "Visibility".
2. Confirm "Accounts" renders the same user table/create-user form as before, and creating/editing a user still works (hits `/api/settings/users` as before).
3. Click "Visibility" — confirm `VisibilityEditor` renders with the same accounts/divisions/tribes it showed at the old route, and saving a scope still works (hits `/api/settings/performance-visibility` as before).
4. Navigate to `/settings/performance-visibility` directly — confirm it redirects to `/settings/users?tab=visibility` and lands on the Visibility tab.
5. Confirm the nav dropdown under Settings now shows one "User access" entry (and the "Team roster" entry from Task 1), no separate "Visibility" entry.

- [ ] **Step 11: Commit**

```bash
git add src/lib/nav.ts src/lib/nav.test.ts src/components/UsersManager.tsx src/components/VisibilityEditor.tsx src/components/UserAccessTabs.tsx "src/app/(authenticated)/settings/users/page.tsx" "src/app/(authenticated)/settings/performance-visibility/page.tsx"
git commit -m "feat: merge Users and Visibility into one User access tab"
```

---

## Self-Review

**Spec coverage:** Both confirmed merge candidates (Squad roster + GitHub mapping; Users + Visibility) have a full task each. The two identified higher-risk ideas — folding these into the main `/settings` tabbed shell, and merging in the Account page — were explicitly scoped out per the user's confirmation of only items 1 and 2, and are not attempted here.

**Placeholder scan:** No TBD/TODO markers; every step has real code or a real command. The one soft instruction ("skip if the exact wording can't be located cleanly") is in the cosmetic label-polish step only (Task 1, Step 10), which is explicitly marked non-blocking.

**Type consistency:** `TeamRosterTabs` takes exactly `SquadRosterEditorProps` (re-exported from `SquadRosterEditor.tsx`) and passes it through unchanged to `SquadRosterEditor`. `UserAccessTabs` takes `{ users: UsersManagerProps; visibility: VisibilityEditorProps }`, matching the two components' existing prop names exactly, and the new `users/page.tsx` builds both nested objects with the exact same field construction the two original pages used (verified against `src/app/(authenticated)/settings/users/page.tsx` and `src/app/(authenticated)/settings/performance-visibility/page.tsx` as they exist today).
