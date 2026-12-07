# Workload

Workload is the Jira capacity board: people over/under load with a squad × project WIP grid. `/performance/people` redirects here.

## Sub-features

- `load-open` opens `/performance/workload`.
- `load-redirect` sends `/performance/people` to Workload.
- `load-heading` shows `h1` Workload.
- `load-data` loads `GET /api/performance/workload` with the session.

## How to get to it (user POV)

- Open **Engineering** → **Workload**.
- Visit `/performance/workload`.
- Visit `/performance/people` (redirects).

## Driving it with verify-performance

Preconditions:

- Doctor and login with an Engineering role (admin, manager, or supervisor).
- `"must_change_password":false`.

- **Open.** Run `verify-performance get /performance/workload artifacts/workload/page.html`. HTTP 200.
- **Heading.** HTML contains `h1` text Workload.
- **People alias.** Run `verify-performance get /performance/people artifacts/workload/from-people.html`. Ends on Workload (helper follows redirects). HTML still has `h1` Workload.
- **Data.** Run `verify-performance api "/api/performance/workload" artifacts/workload/api.json`. `"success":true`.
- **Proof.** Keep the HTML and JSON.

## Gotchas

- Query locks `?squad=` and `?project=` AND-filter the grid. Default proof uses no query string.
- Personal pages live at `/performance/people/[id]`, not the directory URL.
