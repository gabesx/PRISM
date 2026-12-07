# Leaderboard

Leaderboard shows top completers and squad bug budget for admin and manager. Other roles do not get a nav item; the route 404s.

## Sub-features

- `board-open` opens `/leaderboard` for admin or manager.
- `board-heading` shows `h1` Leaderboard.
- `board-data` loads `GET /api/performance/leaderboard` with the session.
- `board-hidden` is not shown in Engineering nav for supervisor.

## How to get to it (user POV)

- Open **Engineering** → **Leaderboard**.
- Visit `/leaderboard` directly while signed in as admin or manager.

## Driving it with verify-performance

Preconditions:

- Doctor and login as `admin@example.id` or `manager@example.id`.
- `"must_change_password":false`.

- **Open.** Run `verify-performance get /leaderboard artifacts/leaderboard/page.html`. HTTP 200.
- **Heading.** HTML contains `Leaderboard` as the page `h1`.
- **Data.** Run `verify-performance api "/api/performance/leaderboard" artifacts/leaderboard/api.json`. `"success":true`.
- **Proof.** Keep both files.

## Gotchas

- Supervisor login: this feature is unreachable by design (404). Report skip, do not call it verified via admin.
- Empty leaderboard JSON is still success when no one completed work in the period.
