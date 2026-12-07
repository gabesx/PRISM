# Team Performance

Team Performance is the Engineering home: assigned work, completion, and quality for the signed-in user's visible team in a date range.

## Sub-features

- `home-open` opens `/performance` after sign-in.
- `home-chrome` shows AppHeader brand Performance, Engineering nav, and Sign out.
- `home-heading` shows eyebrow Engineering throughput and `h1` Performance.
- `home-data` loads team rows from `GET /api/performance` with the same session.

## How to get to it (user POV)

- After sign-in, the app sends you here (unless `must_change_password`).
- Choose the header brand **Performance**.
- Open **Engineering** → **Team Performance**.

## Driving it with verify-performance

Preconditions:

- Doctor and login succeeded.
- Login JSON has `"must_change_password":false`. Otherwise skip this feature and report the mcp landing instead.

- **Open home.** Run `verify-performance get /performance artifacts/team-performance/page.html`. HTTP 200.
- **Chrome.** The HTML contains the brand text `Performance`, `Dashboard`, button text `Engineering`, and `Sign out`.
- **Heading.** The HTML contains `Engineering throughput` and `<h1 …>Performance</h1>` (or the `h1` text Performance).
- **Data.** Run `verify-performance api "/api/performance" artifacts/team-performance/api.json`. Body includes `"success":true`. Empty `data: []` is still a pass if `success` is true (roster/pool may hide everyone).
- **Proof.** Keep both files. Page HTML is the user-visible shell; JSON is the payload the page fetches.

## Gotchas

- `/performance/people` is not this page; it redirects to Workload.
- KPI numbers paint client-side. SSR HTML is enough for identity; the API file is the data proof.
- Do not click **Sync from Jira**, **Refresh** against live Jira, or **Export CSV** in a default verify run (export is a mutation-free download but not required for this feature's identity proof).
- Admin-only columns may be absent for manager/supervisor. Do not assert admin-only keys unless logged in as admin.
