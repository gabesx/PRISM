---
name: verify-performance
description: Drive the Allofresh Performance Dashboard (Next.js web UI at a dedicated verify port) the way a user does — sign in, open Engineering pages, capture HTML/API evidence. Use when proving a UI or auth change works, before claiming a dashboard/settings/login fix is done, or when asked to verify this app.
---

# Verify Performance Dashboard

Primary surface is the **web UI** (Next.js App Router). APIs under `/api/*` are the same session. There is no CLI/TUI. Vitest covers unit logic; it does not replace this skill.

Repo root is three directories above this skill (`.cursor/skills/verify-performance/`).

## Isolate

The app binds a port; **Postgres is shared** (`DATABASE_URL` in `.env`). Two Next processes can run side by side on different ports, but they share accounts, roster, and Jira rows. Never drive `localhost:3000` if that is the user's session. Always launch on `VERIFY_PORT` (default `3017`). Do not change passwords, Settings, roster, or trigger Jira/GitHub sync from a verification run. Login only creates a `session` cookie.

If `127.0.0.1:$VERIFY_PORT` is already in use, stop. Do not steal the port.

## Launch

```bash
.cursor/skills/verify-performance/bin/verify-performance launch
```

This runs `npm run dev -- -p "$VERIFY_PORT"` from the repo root (loads `.env`). Ready when `GET http://127.0.0.1:$VERIFY_PORT/login` returns 200 and the HTML contains the heading `Performance Dashboard`. Pid is written to `artifacts/.verify-next.pid`.

Teardown: `verify-performance cleanup` (kills only that pid).

Requires a working `.env` (`DATABASE_URL`, `SESSION_SECRET`). Seeded accounts (password `password123` unless already changed):

| Role | Email |
|---|---|
| admin | admin@example.id |
| supervisor | supervisor@example.id |
| manager | manager@example.id |

Override with `VERIFY_EMAIL` / `VERIFY_PASSWORD`. If every documented seed password returns 401, the accounts were changed in Settings → My account; set `VERIFY_PASSWORD` before claiming `login-success` or any Engineering page. Fresh seed sets `mustChangePassword`; those sessions land on `/settings/account` until the password is changed. Do not change it during verification — prove login on My account instead, and skip Engineering pages for that account.

## Doctor

```bash
.cursor/skills/verify-performance/bin/verify-performance doctor
```

Read-only. Passes when:

- the pid file process is alive
- `GET /login` is 200
- body contains `Performance Dashboard` and `id="email"`
- `GET /performance` without a cookie redirects to `/login`

If anything looks off, run doctor before driving.

## Drive

Harness: `.cursor/skills/verify-performance/bin/verify-performance` (curl + session cookie). Cursor browser tools are optional extra proof against the same `VERIFY_PORT`; they are not a second source of truth.

```bash
.cursor/skills/verify-performance/bin/verify-performance login
.cursor/skills/verify-performance/bin/verify-performance get /performance artifacts/team-performance/page.html
.cursor/skills/verify-performance/bin/verify-performance api /api/performance artifacts/team-performance/api.json
```

Stable handles (from the repo, not coordinates):

- Login: `label` **Email** → `#email`; **Password** → `#password`; submit button **Sign in**
- Header brand link: **Performance** → `/performance`
- Nav group buttons: **Engineering**, **Settings** (open dropdown, then the item link)
- Engineering items: **Team Performance** `/performance`, **Leaderboard** `/leaderboard`, **Dashboard** `/performance/github-dashboard`, **Workload** `/performance/workload`, **Trends** `/performance/trends`
- Settings items: **General** `/settings`, **User Management** `/settings/users`, **Team Roster** `/settings/squad`, **My account** `/settings/account`
- Sign out: button text **Sign out**
- Team Performance heading: `h1` **Performance**; eyebrow **Engineering throughput**
- Leaderboard heading: `h1` **Leaderboard**
- Workload heading: `h1` **Workload**
- My account heading: `h1` **My account**

Read the feature map under `features/` before claiming a page works. Drive the real user path (login form or authenticated navigation), not a test-only endpoint. `GET /api/auth/login` is the form's own POST target — using it with the same email/password the form sends is the user path.

## Evidence

Write under `.cursor/skills/verify-performance/artifacts/<feature>/`. Keep artifacts after cleanup.

Proof standards:

- Capture the action (login POST status / redirect) and the resulting page or API body.
- Authenticated HTML must include the AppHeader brand `Performance` and the page `h1`.
- Dashboard data: `GET /api/performance` with the session cookie returns `"success":true` (empty team is still success).
- Unauthenticated `/performance` must redirect to `/login`.
- Do not treat Vitest passing as UI proof.
- Mocks: do not call Jira/GitHub live from this skill. Seeded or already-synced DB rows are the production-shaped data this app already serves.

## Cleanup

```bash
.cursor/skills/verify-performance/bin/verify-performance cleanup
```

Kills only the pid in `artifacts/.verify-next.pid`. Removes the pid file and cookie jar. Leaves `artifacts/**/*.html` and `artifacts/**/*.json`.

## Helpers

All commands below are run from the **repo root**. The script is executable.

```bash
.cursor/skills/verify-performance/bin/verify-performance launch
.cursor/skills/verify-performance/bin/verify-performance doctor
.cursor/skills/verify-performance/bin/verify-performance login
.cursor/skills/verify-performance/bin/verify-performance get <path> <outfile>
.cursor/skills/verify-performance/bin/verify-performance api <path> <outfile>
.cursor/skills/verify-performance/bin/verify-performance cleanup
```

Env: `VERIFY_PORT` (default `3017`), `VERIFY_EMAIL`, `VERIFY_PASSWORD`.
