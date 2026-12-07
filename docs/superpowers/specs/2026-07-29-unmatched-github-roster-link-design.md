# Unmatched GitHub → roster link (per-row)

Date: 2026-07-29  
Status: Implemented  
Extends: `2026-07-28-github-roster-mapping-design.md`

## Goal

On Settings → GitHub mapping (`/settings/github-roster`), each **Unmatched GitHub** row can be linked to an unlinked roster member via a select + **Link** control on the right side of the row.

Example layout:

```
@robzimpulse · kugelfang.killaruna@gmail.com  [org]   |  [Select roster member ▾]  [Link]
```

## Decisions

| Topic | Choice |
| --- | --- |
| Save UX | Select + **Link** button per row (not save-on-change) |
| Existing **Link manually** section | Keep for now (typed login still useful when identity is missing from Unmatched) |
| Approach | UI-only; reuse existing `POST /api/settings/github-roster` |
| Dropdown candidates | Roster members not already linked (same set as current manual form: `unmatchedRoster` + members still only in suggestions) |
| Schema / new API | None |

## Behavior

1. **Unmatched GitHub** continues to list identities that are not email-suggested and not already linked (unchanged match logic).
2. Each row shows identity on the left (`@login · email` + `org` / `commit` badge) and controls on the right:
   - `<select>` of unlinked roster members (`name` + email when present), sorted by name, placeholder “Select…”
   - **Link** button, disabled until a member is selected or while a save/reload is in progress
3. On **Link**, POST `{ links: [{ rosterMemberId, githubLogin, githubUserId }] }` using that identity’s login and userId.
4. On success: status message, reload mapping payload; the GitHub identity leaves Unmatched; the roster member appears under **Already linked**.
5. On failure: reuse existing error handling (including “login already belongs to another roster member” when `updated === 0`).
6. Selecting the same roster member on two different Unmatched rows before either saves is a client race; server still rejects duplicate `githubLogin`. No multi-select locking in v1.

## Out of scope

- Removing or redesigning **Link manually**
- Bulk link / multi-row save
- New API routes or Prisma columns
- Changing auto-suggestion / email match rules
- Linking already-linked roster members (must Unlink first)

## Files

| File | Change |
| --- | --- |
| `src/components/GithubRosterMapper.tsx` | Per-row select + Link on Unmatched GitHub; shared candidate list with manual form |

No backend changes required.

## Success criteria

- Admin can link an unmatched GitHub identity to an unlinked roster member from that row without typing the login.
- After link, the identity disappears from Unmatched and the member shows under Already linked.
- **Link manually** still works for typed logins.
- Duplicate login / already-linked conflicts still surface as errors.
