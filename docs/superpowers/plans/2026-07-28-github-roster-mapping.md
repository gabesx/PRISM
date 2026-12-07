# GitHub ↔ Squad Roster Mapping Implementation Plan

> **Status: Shipped** (2026-07). Checkboxes below are historical. Spec:
> `docs/superpowers/specs/2026-07-28-github-roster-mapping-design.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Settings → GitHub mapping where admins confirm email-based matches between GitHub identities and squad roster members, saving `githubLogin` / `githubUserId` on the roster row.

**Architecture:** Pure matching logic in `src/lib/scm/githubRosterMatch.ts` (unit-tested). GitHub org emails via GraphQL (best-effort) plus commit `author_email`/`author_handle` from `scm_activities`. API at `/api/settings/github-roster` computes suggestions and persists confirmed links. Client page mirrors the squad roster settings pattern.

**Tech Stack:** Next.js App Router, Prisma/Postgres, Vitest, existing GitHub settings + SCM tables.

## Global Constraints

- Do not change GitHub org membership — only this app’s roster rows.
- Matches require user confirm before save (no auto-link on sync).
- Email compare is trim + lowercase.
- Org emails first; commit emails only as fallback / when org fetch fails.
- Permission: `manage_users` on page + API.
- Use `npx prisma migrate deploy` for remote DBs (never `migrate reset`).
- Follow existing UI patterns from `SquadRosterEditor` / settings pages (slate/emerald/indigo utility classes).

## File map

| File | Responsibility |
| --- | --- |
| `prisma/schema.prisma` + migration | `githubLogin`, `githubUserId` on `SquadRosterMember` |
| `src/lib/scm/githubRosterMatch.ts` | Normalize email, merge identities, build suggestions/conflicts |
| `src/lib/scm/githubRosterMatch.test.ts` | Unit tests for matching |
| `src/lib/scm/github.ts` | Fetch org member identities + emails (GraphQL + optional REST public email) |
| `src/lib/scm/githubRoster.ts` | Assemble match payload (org + SCM fallback + roster rows) |
| `src/app/api/settings/github-roster/route.ts` | GET suggestions / POST save / DELETE unlink |
| `src/components/GithubRosterMapper.tsx` | Confirm UI |
| `src/app/(authenticated)/settings/github-roster/page.tsx` | Settings page shell |
| `src/lib/nav.ts` | Settings nav item |

---

### Task 1: Schema — GitHub fields on roster

**Files:**
- Modify: `prisma/schema.prisma` (`SquadRosterMember`)
- Create: `prisma/migrations/20260728180000_add_squad_roster_github/migration.sql`
- Test: verify with `npx prisma generate` and `npx prisma migrate deploy` (or `migrate status`)

**Interfaces:**
- Produces: `SquadRosterMember.githubLogin: string | null`, `SquadRosterMember.githubUserId: string | null`

- [ ] **Step 1: Update Prisma model**

In `SquadRosterMember`, after `email`, add:

```prisma
  githubLogin   String?  @map("github_login")
  githubUserId  String?  @map("github_user_id")
```

- [ ] **Step 2: Add migration SQL**

```sql
ALTER TABLE "squad_roster_members"
ADD COLUMN "github_login" TEXT,
ADD COLUMN "github_user_id" TEXT;
```

- [ ] **Step 3: Generate client and apply migration safely**

Run:

```bash
npx prisma generate
npx prisma migrate deploy
```

Expected: client regenerates; migration applied (or already applied). Do **not** run `migrate reset`.

- [ ] **Step 4: Commit**

```bash
git add prisma/schema.prisma prisma/migrations/20260728180000_add_squad_roster_github/
git commit -m "Add githubLogin and githubUserId to squad roster members."
```

---

### Task 2: Pure matching helpers (TDD)

**Files:**
- Create: `src/lib/scm/githubRosterMatch.ts`
- Create: `src/lib/scm/githubRosterMatch.test.ts`

**Interfaces:**
- Produces:
  - `normalizeEmail(email: string | null | undefined): string | null`
  - `type GithubIdentity = { login: string; userId: string | null; email: string; source: "org" | "commit" }`
  - `type RosterLite = { id: number; name: string; email: string | null; githubLogin: string | null; githubUserId: string | null }`
  - `type MatchSuggestion = { rosterMemberId: number; rosterName: string; rosterEmail: string; githubLogin: string; githubUserId: string | null; githubEmail: string; source: "org" | "commit" }`
  - `type MatchConflict = { kind: "duplicate_roster_email" | "github_already_linked"; email?: string; githubLogin?: string; rosterMemberIds: number[] }`
  - `buildGithubRosterMatchResult(roster: RosterLite[], identities: GithubIdentity[]): { suggestions: MatchSuggestion[]; linked: RosterLite[]; unmatchedGithub: GithubIdentity[]; unmatchedRoster: RosterLite[]; conflicts: MatchConflict[] }`

Matching rules (implement exactly):

1. Normalize emails with trim + lowercase; empty → null.
2. Prefer `source: "org"` over `"commit"` when the same login appears twice (keep org email if present).
3. Suggest only when exactly one roster member shares the identity email AND that member’s `githubLogin` is null or equal to this login.
4. If two+ roster members share an email → conflict `duplicate_roster_email`, no suggestion for that email.
5. If a different roster row already has this `githubLogin` → conflict `github_already_linked`, no suggestion.
6. `linked` = roster rows with non-null `githubLogin`.
7. `unmatchedGithub` = identities with email that did not produce a suggestion and are not already the linked login for someone.
8. `unmatchedRoster` = roster rows with no `githubLogin` that are not in suggestions (includes missing email).

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from "vitest";
import {
  buildGithubRosterMatchResult,
  normalizeEmail,
} from "@/lib/scm/githubRosterMatch";

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Emile@Allofresh.id ")).toBe("emile@allofresh.id");
  });
  it("returns null for blank", () => {
    expect(normalizeEmail("  ")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe("buildGithubRosterMatchResult", () => {
  const roster = [
    { id: 1, name: "Emile", email: "emile@allofresh.id", githubLogin: null, githubUserId: null },
    { id: 2, name: "No Email", email: null, githubLogin: null, githubUserId: null },
    { id: 3, name: "Linked", email: "linked@allofresh.id", githubLogin: "linked-gh", githubUserId: "99" },
  ];

  it("suggests a unique email match", () => {
    const result = buildGithubRosterMatchResult(roster, [
      { login: "emile", userId: "1", email: "Emile@allofresh.id", source: "org" },
    ]);
    expect(result.suggestions).toEqual([
      {
        rosterMemberId: 1,
        rosterName: "Emile",
        rosterEmail: "emile@allofresh.id",
        githubLogin: "emile",
        githubUserId: "1",
        githubEmail: "emile@allofresh.id",
        source: "org",
      },
    ]);
  });

  it("prefers org identity over commit for same login", () => {
    const result = buildGithubRosterMatchResult(
      [roster[0]],
      [
        { login: "emile", userId: null, email: "emile@allofresh.id", source: "commit" },
        { login: "emile", userId: "1", email: "emile@allofresh.id", source: "org" },
      ]
    );
    expect(result.suggestions[0]?.source).toBe("org");
    expect(result.suggestions[0]?.githubUserId).toBe("1");
  });

  it("flags duplicate roster emails as conflicts", () => {
    const dup = [
      { id: 1, name: "A", email: "same@x.id", githubLogin: null, githubUserId: null },
      { id: 2, name: "B", email: "same@x.id", githubLogin: null, githubUserId: null },
    ];
    const result = buildGithubRosterMatchResult(dup, [
      { login: "same", userId: "2", email: "same@x.id", source: "org" },
    ]);
    expect(result.suggestions).toEqual([]);
    expect(result.conflicts.some((c) => c.kind === "duplicate_roster_email")).toBe(true);
  });

  it("lists linked and unmatched roster without email", () => {
    const result = buildGithubRosterMatchResult(roster, []);
    expect(result.linked.map((r) => r.id)).toEqual([3]);
    expect(result.unmatchedRoster.map((r) => r.id).sort()).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
npm test -- src/lib/scm/githubRosterMatch.test.ts
```

Expected: FAIL (module / exports missing).

- [ ] **Step 3: Implement `githubRosterMatch.ts`**

Implement the types and functions described in Interfaces so all tests pass. Keep the file free of Prisma/fetch.

- [ ] **Step 4: Run tests — expect PASS**

```bash
npm test -- src/lib/scm/githubRosterMatch.test.ts
```

Expected: all tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/scm/githubRosterMatch.ts src/lib/scm/githubRosterMatch.test.ts
git commit -m "Add GitHub↔roster email matching helpers with tests."
```

---

### Task 3: Fetch GitHub org identities (best-effort)

**Files:**
- Modify: `src/lib/scm/github.ts`
- Create: `src/lib/scm/githubRoster.ts` (assembler; org fetch wired here)

**Interfaces:**
- Consumes: `getGithubCreds()`, `GithubCreds`, existing `githubFetch` pattern (export `githubFetch` if still private — or add a sibling fetch helper)
- Produces:
  - `fetchGithubOrgMemberIdentities(creds: GithubCreds): Promise<{ identities: GithubIdentity[]; warning: string | null }>`
  - GraphQL query against `creds.apiUrl` replaced carefully: GraphQL is `https://api.github.com/graphql` (or enterprise `/api/graphql`). For `api.github.com`, POST to `https://api.github.com/graphql`. For GHES-style `apiUrl`, derive `${origin}/graphql` from the REST base.

Org fetch strategy:

1. Try GraphQL `organization(login: $org) { membersWithRole(first: 100) { nodes { login databaseId email organizationVerifiedDomainEmails(login: $org) } pageInfo { hasNextPage endCursor } } }` (paginate with `after`).
2. For each member, email priority: first verified-domain email → public `email` field → skip if none.
3. On GraphQL failure (401/403/404/network), return `{ identities: [], warning: "…" }` — do not throw.
4. Map to `GithubIdentity` with `source: "org"`, `userId: String(databaseId)`.

Also produce:

```ts
export async function loadCommitGithubIdentities(): Promise<GithubIdentity[]>
```

in `githubRoster.ts`:

```ts
const rows = await prisma.scmActivity.findMany({
  where: {
    provider: "github",
    authorEmail: { not: null },
    authorHandle: { not: null },
    kind: "commit",
  },
  select: { authorEmail: true, authorHandle: true },
  distinct: ["authorEmail", "authorHandle"],
});
```

Map to `{ login: handle, userId: null, email, source: "commit" }` using `normalizeEmail`.

And:

```ts
export async function buildGithubRosterMappingPayload(): Promise<{
  configured: boolean;
  warning: string | null;
  suggestions: MatchSuggestion[];
  linked: RosterLite[];
  unmatchedGithub: GithubIdentity[];
  unmatchedRoster: RosterLite[];
  conflicts: MatchConflict[];
}>
```

Logic:

1. `getGithubCreds()` → if null, return `configured: false` and empty lists.
2. Load roster members (`id, name, email, githubLogin, githubUserId`).
3. `org = await fetchGithubOrgMemberIdentities(creds)` (catch → warning).
4. `commits = await loadCommitGithubIdentities()`.
5. Merge identities: start with org list keyed by login; add commit identities only if login not already present **or** existing entry has no email.
6. `buildGithubRosterMatchResult(roster, merged)`.
7. Return with `configured: true` and `warning` from org fetch.

- [ ] **Step 1: Implement org fetch + assembler** (no new unit tests required beyond matching; optional smoke via TypeScript compile)

- [ ] **Step 2: Run unit tests still green**

```bash
npm test -- src/lib/scm/githubRosterMatch.test.ts
```

- [ ] **Step 3: Commit**

```bash
git add src/lib/scm/github.ts src/lib/scm/githubRoster.ts
git commit -m "Fetch GitHub org and commit emails for roster mapping."
```

---

### Task 4: API route

**Files:**
- Create: `src/app/api/settings/github-roster/route.ts`

**Interfaces:**
- Consumes: `requirePermission("manage_users")`, `buildGithubRosterMappingPayload()`, `bumpCacheVersion()`, prisma
- Produces: REST handlers GET / POST / DELETE as in the design spec

- [ ] **Step 1: Implement GET**

```ts
export async function GET() {
  const actor = await requirePermission("manage_users");
  if (!actor) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  const payload = await buildGithubRosterMappingPayload();
  return NextResponse.json({ success: true, ...payload });
}
```

- [ ] **Step 2: Implement POST**

Body: `{ links: { rosterMemberId: number; githubLogin: string; githubUserId?: string | null }[] }`

For each link:

1. Validate ids/login non-empty.
2. `update` roster member: set `githubLogin`, `githubUserId` (trim or null).
3. Skip unknown ids.

Then `bumpCacheVersion()` once; audit `performance.github_roster_linked` with count.

Return `{ success: true, updated: number, cache: { version } }`.

- [ ] **Step 3: Implement DELETE**

`?rosterMemberId=N` → set `githubLogin`/`githubUserId` to null; bump cache; audit `performance.github_roster_unlinked`.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/settings/github-roster/route.ts
git commit -m "Add GitHub roster mapping API endpoints."
```

---

### Task 5: Settings UI + nav

**Files:**
- Create: `src/components/GithubRosterMapper.tsx`
- Create: `src/app/(authenticated)/settings/github-roster/page.tsx`
- Modify: `src/lib/nav.ts` (add item next to Squad roster)

**Interfaces:**
- Page: `manage_users` gate like squad page; if GitHub not configured, show amber message + link to `/settings`.
- Client: fetch GET on mount; show four sections; Save selected → POST; Unlink → DELETE.

UI details:

- Suggested matches: checkbox (default checked), columns Roster / Email / GitHub / Source badge.
- Bulk Save selected button.
- Already linked: name, email, `@login`, Unlink button.
- Unmatched GitHub / unmatched roster as simple lists.
- Show `warning` if present.
- Status line for success/error.
- Note: “Saving only updates this app’s roster — not GitHub.”

Nav entry:

```ts
{ label: "GitHub mapping", href: "/settings/github-roster", hint: "Link GitHub logins" },
```

under the same `canManageUsers` block as Squad roster.

- [ ] **Step 1: Implement page + component + nav**

- [ ] **Step 2: Lint**

```bash
npm run lint
```

Expected: clean.

- [ ] **Step 3: Manual check**

1. Open `/settings/github-roster` with GitHub configured and roster emails filled.
2. Confirm suggestions appear for matching emails.
3. Save one → refresh → appears under Already linked.
4. Unlink → github fields cleared.
5. With GitHub disabled → configuration message, no crash.

- [ ] **Step 4: Commit**

```bash
git add src/components/GithubRosterMapper.tsx "src/app/(authenticated)/settings/github-roster/page.tsx" src/lib/nav.ts
git commit -m "Add Settings GitHub mapping page for roster links."
```

---

### Task 6: Spec/status + PR note

**Files:**
- Modify: `docs/superpowers/specs/2026-07-28-github-roster-mapping-design.md` — set Status to `Implemented` (or leave if shipping separately)

- [ ] **Step 1: Update design status line**

- [ ] **Step 2: Commit if changed**

```bash
git add docs/superpowers/specs/2026-07-28-github-roster-mapping-design.md
git commit -m "Mark GitHub roster mapping design implemented."
```

---

## Spec coverage check

| Spec requirement | Task |
| --- | --- |
| Suggest + confirm save | 2, 4, 5 |
| Org emails then commit fallback | 3 |
| `githubLogin` / `githubUserId` columns | 1 |
| `/settings/github-roster` + nav | 5 |
| GET/POST/DELETE API | 4 |
| Conflicts / unmatched sections | 2, 5 |
| No GitHub membership changes | Global + UI copy |
| Cache bump + audit | 4 |

## Placeholder scan

None intentional — GraphQL field names may need a one-line adjust if the live org schema differs; implementer should log the GraphQL error body into `warning` rather than inventing fields.
