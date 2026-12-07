# Unmatched GitHub → Roster Link Implementation Plan

> **Status: Shipped** (2026-07). Spec:
> `docs/superpowers/specs/2026-07-29-unmatched-github-roster-link-design.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins link each Unmatched GitHub identity to an unlinked roster member via select + Link on that row.

**Architecture:** UI-only change in `GithubRosterMapper.tsx`. Reuse existing `POST /api/settings/github-roster` with `{ links: [{ rosterMemberId, githubLogin, githubUserId }] }`. Share the same unlinked-candidate list already used by **Link manually**. No API or schema changes.

**Tech Stack:** Next.js App Router, React client component, existing settings API.

## Global Constraints

- Select + **Link** per unmatched row (not save-on-change).
- Keep the existing **Link manually** section unchanged in behavior.
- Dropdown = roster members not already linked (`unmatchedRoster` + members still only in suggestions), sorted by name.
- Pass `githubUserId` from the unmatched identity when present (unlike typed manual link which uses `null`).
- No new API routes, Prisma columns, or match-logic changes.
- Follow existing slate / indigo / emerald utility patterns in `GithubRosterMapper.tsx`.

## File map

| File | Responsibility |
| --- | --- |
| `src/components/GithubRosterMapper.tsx` | Per-row select + Link on Unmatched GitHub; shared candidates with manual form |
| `docs/superpowers/specs/2026-07-29-unmatched-github-roster-link-design.md` | Spec (already approved; no code change) |

---

### Task 1: Per-row link controls on Unmatched GitHub

**Files:**
- Modify: `src/components/GithubRosterMapper.tsx`

**Interfaces:**
- Consumes: existing `POST /api/settings/github-roster`, `load()`, `manualCandidates` (or equivalent shared list), `GithubIdentity`, `busy` / `status`
- Produces: row state `unmatchedLinks: Record<string, string>` keyed by `identity.login` → selected `rosterMemberId` string; `linkUnmatched(identity)` POST helper

- [ ] **Step 1: Add per-row selection state**

Near the other `useState` hooks in `GithubRosterMapper`, add:

```tsx
const [unmatchedLinks, setUnmatchedLinks] = useState<Record<string, string>>({});
```

Clear this map after a successful reload in `load()` once mapping is set (optional but avoids stale selections):

```tsx
setUnmatchedLinks({});
```

Place that call next to `setData(mapping)` / `setSelected(...)` inside the successful `load()` path.

- [ ] **Step 2: Add `linkUnmatched` handler**

Reuse the same POST shape as `saveManualLink`, but take the identity from the row (include `userId`):

```tsx
async function linkUnmatched(identity: GithubIdentity) {
  const rosterMemberId = Number(unmatchedLinks[identity.login] ?? "");
  if (!Number.isInteger(rosterMemberId) || rosterMemberId <= 0) {
    setStatus({ ok: false, message: "Pick a roster member to link." });
    return;
  }

  setBusy(true);
  setStatus(null);
  try {
    const response = await fetch("/api/settings/github-roster", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        links: [
          {
            rosterMemberId,
            githubLogin: identity.login,
            githubUserId: identity.userId,
          },
        ],
      }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success) {
      setStatus({ ok: false, message: payload.message ?? "Could not save GitHub link." });
      return;
    }
    if (payload.updated === 0) {
      setStatus({
        ok: false,
        message: "Link was not saved — that login may already belong to another roster member.",
      });
      return;
    }
    setStatus({ ok: true, message: `Linked @${identity.login}.` });
    await load();
  } catch {
    setStatus({ ok: false, message: "Network error saving GitHub link." });
  } finally {
    setBusy(false);
  }
}
```

Keep `saveManualLink` as-is (typed login path).

- [ ] **Step 3: Ensure shared candidate list is computed before Unmatched section**

Keep the existing `manualCandidates` IIFE (unmatched roster + suggestion members, sorted by name). Both **Link manually** and Unmatched rows use this list. Do not invent a second candidate builder.

- [ ] **Step 4: Replace Unmatched GitHub list markup**

Replace the informational `<ul>` in the Unmatched GitHub section with a flex row layout:

```tsx
<section className="rounded-xl bg-white p-6 shadow-sm">
  <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
    Unmatched GitHub
  </h2>
  <p className="mt-1 text-sm text-slate-500">
    Link identities that did not auto-match by email to an unlinked roster member.
  </p>
  {data.unmatchedGithub.length === 0 ? (
    <p className="mt-3 text-sm text-slate-500">No unmatched GitHub identities.</p>
  ) : (
    <ul className="mt-3 divide-y divide-slate-100">
      {data.unmatchedGithub.map((identity) => {
        const selectedId = unmatchedLinks[identity.login] ?? "";
        return (
          <li
            key={identity.login}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 text-sm text-slate-700">
              <span className="font-medium">@{identity.login}</span> · {identity.email}{" "}
              {sourceBadge(identity.source)}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedId}
                onChange={(e) =>
                  setUnmatchedLinks((previous) => ({
                    ...previous,
                    [identity.login]: e.target.value,
                  }))
                }
                disabled={busy || manualCandidates.length === 0}
                aria-label={`Roster member for @${identity.login}`}
                className="min-w-[12rem] rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="">Select…</option>
                {manualCandidates.map((member) => (
                  <option key={member.id} value={String(member.id)}>
                    {member.name}
                    {member.email ? ` (${member.email})` : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void linkUnmatched(identity)}
                disabled={busy || !selectedId}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Link
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  )}
</section>
```

If `manualCandidates.length === 0`, selects stay disabled; empty Unmatched list still shows the existing empty copy.

- [ ] **Step 5: Manual smoke check**

Run: `npm run dev`

Open `/settings/github-roster`:

1. Unmatched GitHub rows show select + Link on the right.
2. Link disabled until a member is chosen.
3. Linking moves the identity out of Unmatched and the member into Already linked.
4. **Link manually** still works for typed logins.
5. Suggested matches / Unlink still work.

- [ ] **Step 6: Commit**

```bash
git add src/components/GithubRosterMapper.tsx
git commit -m "Add per-row roster linking on Unmatched GitHub."
```

---

### Task 2: Spec checklist + leftover polish

**Files:**
- None required unless smoke finds a bug

- [ ] **Step 1: Confirm against the design spec**

Check `docs/superpowers/specs/2026-07-29-unmatched-github-roster-link-design.md`:

- [ ] Select + Link per unmatched row
- [ ] Candidates = unlinked roster only (shared with manual form)
- [ ] POST reuses existing API with identity login + userId
- [ ] Link manually kept
- [ ] No API / schema changes
- [ ] Success clears identity from Unmatched after reload

- [ ] **Step 2: Commit any fixups** (only if needed)

```bash
git add src/components/GithubRosterMapper.tsx
git commit -m "Polish Unmatched GitHub roster link UX."
```

---

## Spec coverage (self-review)

| Spec item | Task |
| --- | --- |
| Select + Link per Unmatched row | 1 |
| Keep Link manually | 1 (untouched) |
| UI-only / reuse POST | 1 |
| Shared unlinked candidates | 1 (`manualCandidates`) |
| Pass githubUserId from identity | 1 (`linkUnmatched`) |
| Error when updated === 0 | 1 |
| No multi-select locking | 1 (explicitly omitted) |
| Success criteria / smoke | 1 Step 5, 2 |

## Placeholder / consistency check

- Handler name: `linkUnmatched`; state: `unmatchedLinks`.
- Candidate list name remains `manualCandidates` (already in file).
- Button styling matches existing indigo **Link** on the manual form.
