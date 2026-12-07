# Performance Dashboard verification map

This directory is the maintained source for verifying user-facing behavior of the Allofresh Performance Dashboard. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch a dedicated Next.js instance with `.cursor/skills/verify-performance/bin/verify-performance launch` (`VERIFY_PORT`, default `3017`).
- Repo `.env` has a working `DATABASE_URL` and `SESSION_SECRET`.
- Run `verify-performance doctor` and require `doctor ok`, URL `http://127.0.0.1:$VERIFY_PORT`, and our pid.
- Sign in with `verify-performance login` using `VERIFY_EMAIL` / `VERIFY_PASSWORD` (defaults: `admin@example.id` / `password123`).
- Never drive `localhost:3000` or any instance this run did not start.
- Postgres is shared. Do not mutate Settings, roster, passwords, or trigger sync.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise.
- Prefer labeled form fields, heading text, and route paths over CSS position.
- Treat helper commands as literal.
- If login JSON has `must_change_password: true`, only `sign-in` and `settings-account` are reachable. Skip Engineering features for that account.
- Restore nothing on the shared DB; this skill is read-only besides creating a session cookie.
- Do not delete proof artifacts during cleanup.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes saved HTML that shows the AppHeader brand `Performance` and the page `h1`.
- Data proof includes the JSON from the page's own API with `"success":true`.
- Record the feature ID and entry point with every artifact.
- Report an unreachable path with the attempted command and the unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with verify-performance`
4. `Gotchas`

## Features

- [Sign in](./sign-in.md) covers the login form, session cookie, unauthenticated redirect, and forced password-change landing.
- [Team Performance](./team-performance.md) covers the default Engineering home: heading, header, and team API.
- [Leaderboard](./leaderboard.md) covers admin/manager leaderboard page and API.
- [Workload](./workload.md) covers the capacity board (`/performance/workload`; `/performance/people` redirects here).
- [My account](./settings-account.md) covers opening the signed-in account page without changing the password.
