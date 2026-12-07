# GitHub ↔ Squad roster mapping

Date: 2026-07-28  
Status: Implemented

## Goal

Let admins map GitHub org identities to squad roster members by email, with suggested matches that must be confirmed before save. Mapping lives only in this app — it does not change GitHub org membership.

## Decisions

| Topic | Choice |
| --- | --- |
| UX | Suggest matches, user confirms which to save |
| Email sources | Org emails first (verified-domain / SAML / public), then commit `author_email` fallback |
| Persistence | Columns on `squad_roster_members` (`githubLogin`, `githubUserId`) |
| Placement | New Settings page: `/settings/github-roster` |

## Dependencies

- Roster `email` field (already in `feat/squad-roster-email-and-list-ux`)
- GitHub enabled + org + token in General settings
- Existing SCM activity table for commit-author email fallback

## Data model

Extend `SquadRosterMember`:

- `githubLogin String?` — GitHub username (`login`)
- `githubUserId String?` — GitHub numeric user id as string (stable identity)

No separate link table in v1. One GitHub identity per roster row.

## Matching rules

1. Normalize emails: trim + lowercase.
2. Build a GitHub identity list:
   - Primary: org members with whatever emails GraphQL/REST can return for the configured token (verified-domain emails, SAML NameID email when available, public profile email).
   - Fallback: distinct `(authorLogin or derived login, authorEmail)` from synced `scm_activities` where provider is GitHub and email is present. Prefer identities already known from org list; only add commit-only rows when login can be associated.
3. Auto-suggest when exactly one roster member has the same email as a GitHub identity and that roster row is not already linked to a different GitHub user.
4. Skip / flag conflicts (same email on multiple roster rows, or GitHub login already linked elsewhere).

## UI

**Settings → GitHub mapping** (requires `manage_users`)

Sections:

1. **Suggested matches** — checkbox list: roster name + email ↔ GitHub login + email + source badge (`org` / `commit`). Pre-checked for clean unique matches.
2. **Link manually** — typed GitHub login + roster select (kept for identities missing from Unmatched).
3. **Already linked** — roster row with GitHub login; action to unlink.
4. **Unmatched GitHub** — all org identities not suggested and not already linked (including members with no exposable email); each row can link to an unlinked roster member (select + Link). See `2026-07-29-unmatched-github-roster-link-design.md`.
5. **Roster without email / unmatched** — roster rows that cannot be auto-matched (link to Squad roster to add email).

Actions:

- **Save selected** — write `githubLogin` / `githubUserId` for checked suggestions; bump performance cache; audit log.
- **Unlink** — clear GitHub fields on one roster member.

Empty / error states:

- GitHub not configured → point to Settings → General.
- Org email fetch fails (permissions) → still show commit-email fallback and a warning.

## API

- `GET /api/settings/github-roster` — returns suggestions, linked, unmatched (server computes match set).
- `POST /api/settings/github-roster` — body `{ links: [{ rosterMemberId, githubLogin, githubUserId? }] }` to save confirmed links.
- `DELETE /api/settings/github-roster?rosterMemberId=N` — unlink.

Permission: `manage_users` on all.

## Out of scope (v1)

- Changing GitHub org membership
- Many-to-one GitHub aliases table
- Auto-linking during SCM sync without confirm
- GitLab mapping (same pattern later)

Manual linking from Unmatched GitHub (select roster member + Link) is specified in `2026-07-29-unmatched-github-roster-link-design.md`.

## Success criteria

- Admin can open Settings → GitHub mapping and see suggestions based on email.
- Confirming saves GitHub login onto the roster member and survives refresh.
- Unlink clears the mapping without touching GitHub.
- People without exposable GitHub emails remain unmatched and can be linked from
  **Unmatched GitHub** (select + Link) or via **Link manually** / Squad roster email.
