# Performance Module

Engineering-throughput dashboard sourced from Jira (and GitHub / Confluence), built to the
spec in [docs/prd.md](./docs/prd.md) plus shipped extensions beyond the core PRD.

**Surfaces today:** Team Performance, Leaderboard, SCM Dashboard, Trends, Workload, Workload
Analysis (per-person form) and Workload Overview, QA Rituals, Events, People (personal pages),
classic Jira user drill-down, and Settings (Jira/GitHub, squad roster/GitHub mapping,
visibility/users, Workload Analysis template, leave). Architecture map (generated 2026-08-14,
so older than the code): [graphify-out/GRAPH_REPORT.md](./graphify-out/GRAPH_REPORT.md).
Design notes and plans live in [docs/](./docs/).

## Stack

- Next.js (App Router, TypeScript, Tailwind)
- Prisma 6 + PostgreSQL (`DATABASE_URL` for the app, `DIRECT_URL` for migrations)
- Session auth: bcryptjs + JWT cookie (jose), enforced in `src/proxy.ts`
- Vitest + GitHub Actions CI: lint, `tsc`, tests and `next build`; a migration replay + schema
  drift check on a throwaway PostgreSQL; and a dependency audit (see [Migrations](#migrations))

## Getting started

```bash
cp .env.example .env         # fill in your Postgres strings + secrets
npm install                  # postinstall runs `prisma generate`
npx prisma migrate deploy    # apply migrations
npm run db:seed              # default accounts + sample Jira data
npm run dev                  # http://localhost:3000
```

Seeded accounts (password `password123` — change them in Settings → My account,
and manage teammates in Settings → Users). These are for a local database only: never seed a
shared or production database. If one already has them, `npm run perf:flag-seeded-passwords -- --apply`
forces a password change at next sign-in (without `--apply` it only reports).

| Role | Email |
|---|---|
| admin | admin@example.id |
| supervisor | supervisor@example.id |
| manager | manager@example.id |

## Environment (`.env`)

| Key | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string for the app (add `?pgbouncer=true` only behind a transaction pooler) |
| `DIRECT_URL` | Local migrate only (`npm run db:migrate`) — a direct, non-pooled connection |
| `SESSION_SECRET` | JWT signing secret — change in production |
| `ALLOW_WEB_MIGRATE` | Gates the web-triggered sync/backfill (PRD §3.7) |
| `APP_TIMEZONE` | Working-day math timezone (default `Asia/Jakarta`) |
| `CRON_SECRET` | Auth for the cron endpoint `/api/cron/sync` (the `cron` container sends it) |
| `SETTINGS_ENCRYPTION_KEY` | Encrypts Jira/GitHub tokens (and the digest webhook) at rest — 16+ chars. Required before any token can be saved; every environment that reads the same database must use the same value |

## Deployment

Production is self-hosted: Docker Compose behind a Tailscale Funnel, deployed with `docker/deploy.sh`. See
`docs/ops/runbook.md` for the procedure, the hourly `cron` container, backups and rollback.

Vercel is no longer used. The old Vercel deployment notes (Hobby cron, `vercel.json`, `vercel-build`) were removed;
they remain in git history, and `docs/ops/runbook.md` section 9 covers the rollback path to a new Vercel project.

After a fresh database: seed the first accounts with `npm run db:seed`, log in, change the seeded passwords, add Jira
credentials + org ID in Settings, import the roster, and press **Sync from Jira**.

## Migrations

- Prisma replays migrations in **name order**. A new migration must be named after the newest
  existing one (`<14-digit timestamp>_<snake_case>`), and an applied migration is never edited,
  renamed or deleted. A new migration that sorts before an existing one runs before the tables
  it alters exist on any fresh database.
- The app never runs migrations. Apply them with `npm run db:migrate` (uses `DIRECT_URL`) or `docker/deploy.sh`
  before code that needs them goes live.
- CI enforces both rules and proves the history: `scripts/ci/check-migrations.sh` replays every
  migration on an empty PostgreSQL and fails if the result differs from `prisma/schema.prisma`.
  To run it locally against a disposable database (it refuses anything that is not localhost):

  ```bash
  docker run --rm -d --name replay-pg -e POSTGRES_PASSWORD=replay -p 55432:5432 postgres:17
  REPLAY_DATABASE_URL=postgresql://postgres:replay@127.0.0.1:55432/postgres \
    bash scripts/ci/check-migrations.sh
  docker rm -f replay-pg
  ```

- Release checks that need an environment (the pooled database, Upstash) are in `scripts/release/` and
  `docs/release-workload-signoff.md`, with the exact commands and what counts as a pass.
- `npm run test:db` runs the tests that need a real PostgreSQL (sign-offs with real transactions
  and the per-person lock). It needs `DATABASE_URL` to point at a migrated, **disposable** database
  and refuses anything that is not localhost. CI runs it in the `migrations` job.

## What's implemented

### Core (PRD)

- **Database** — PRD §10: `users` (visibility-scope attributes, §2.4), `jira_users`,
  `jira_issues`, dimension tables, `jira_table_history`, `settings`, `audit_logs`, plus SCM /
  roster extensions. See `prisma/schema.prisma`.
- **Auth** — login/logout, role→permission mapping (§2.1), route protection via `src/proxy.ts`.
- **Team Performance** (`/performance`) — §3.1/§3.2 team rows, charts, squad/tribe rollups,
  Def/Bug + Confluence drill-down modals, CSV export, §6–§8 business rules, semester default
  dates, admin field stripping.
- **Classic user drill-down** (`/users/{id}/performance`) — PRD Page B metrics, issue list,
  status-log, export.
- **Settings** — General (Jira/GitHub + sync/backfill + weekly digest), Team Roster
  (squad + GitHub mapping), User Management (accounts + visibility), My account.
- **Jira sync** — live JQL / history / DB read modes, status sync, auto-sync scheduler +
  hourly cron, retention pruning, backfill (admin + `ALLOW_WEB_MIGRATE`).
- **Caching** — versioned read-through cache (memory + optional Upstash Redis).

### Extensions beyond the core PRD

- **SCM / GitHub dashboard** (`/performance/github-dashboard`) — PR KPIs, review health, cycle time,
  stale-PR buckets, review-load, heatmap; GraphQL sync into `scm_activities`.
- **GitHub ↔ roster mapping** (`/settings/squad?tab=github`) — email suggestions, confirm-to-save,
  unmatched per-row Link, manual link; stores `githubLogin` / `githubUserId` on roster rows.
- **Confluence activity** — Team Breakdown columns + Trends section (same Atlassian token).
- **Trends** (`/performance/trends`) — per-person Confluence / Jira / GitHub tables + Defects
  & Bugs over time (severity/priority, department filter, bot toggle).
- **Leaderboard** (`/leaderboard`) — top completers, QA leaders, squad bug budget (admin +
  manager).
- **People directory + personal page** (`/performance/people`, `/performance/people/[id]`) —
  rhythm, quality, activity heatmap, assigned/PR/reported/reviewed tasks.
- **Workload** (`/performance/workload`) — Jira capacity board: people over/under load with a
  squad × Jira-project WIP grid and AND locks (`?squad=…&project=…`).
- **Events** (`/performance/events`) — per-person GitHub activity for a period: PRs, commits,
  issues and comments attributed via the roster's `github_login`, with per-person drill-down
  (`?login=…`). Roster-scoped per §2.4, like every other read.

## Pulling real data from Jira

1. **Settings → General → Jira connection**: enter the site URL, account email, and API
   token, enable the integration, and click **Test connection**.
   To include Confluence activity in Team Breakdown, enable **Show Confluence activity on
   Team Breakdown**, ensure the same API token has permission to read Confluence, then click
   **Test Confluence**.
2. **Settings → Jira sync & backfill** → **Sync from Jira**: pulls issues created since the
   chosen date into `jira_table_history`, upserts the real `jira_users` from the people on
   those issues, and rebuilds the star schema. This is the `Jira Cloud ──sync──▶ raw_history`
   step from PRD §1 (`src/lib/performance/sync.ts`).
3. **Settings → Team Roster → Import from Atlassian team**: pick one of the org's teams
   (admin.atlassian.com → Teams; requires the organization ID in Settings → General) to pull
   its members straight into the roster (division/squad default to the team name). With the
   `squad` full-access pool, the roster defines who appears on the dashboard. If a team's
   members should be QA-scored, add the team name to `performance.qa_division_names`.

If the dashboard looks empty or "mock" after syncing, check the **full-access pool** and the
**squad roster** — with `pool = squad`, only rostered people are shown. Set `pool = all`
(Settings → General) to show every synced user, or import the relevant Atlassian teams.

### Removing the sample dataset

Fresh installs seed a small mock dataset (`acc-00x` users, `AL-100x` issues) so the UI has
something to show before Jira is connected. Once real data is synced, run
`npm run db:clean-mock` to delete it. The seed script also skips the mock dataset
automatically when real Jira issues are already present.

## Configuring Jira

Settings → General → Jira connection: site URL (`https://<org>.atlassian.net`), account
email, and an API token from id.atlassian.com → Security → API tokens. Enable
"Jira integration", test the connection, then flip "Query Jira live via JQL" to switch
the read path to live mode. Custom-field IDs live in `src/lib/performance/jira.ts` (§11).

## Remaining deviations

- **Cache store** — layered: per-process memory, plus shared Upstash Redis when
  `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (or the Upstash-for-Vercel
  `KV_REST_API_*` names) env vars are set. Without them the cache is memory-only, and
  Redis outages degrade to rebuilds rather than errors.
- Indonesian holiday dates for 2026 are estimates — edit them in Settings → General →
  Working days & holidays when the official SKB dates are announced.
- With the `squad` pool and **no roster members**, accounts without a visibility scope see nobody
  (admins still see everyone). An admin can opt in to "everyone sees everyone" with
  `performance.unrestricted_when_roster_empty` (off by default, never enabled automatically). Any
  configured scope still applies, and a scope that is stored but unreadable (not a JSON array) sees
  nobody. See `docs/security-exceptions.md`.
- **Shared cache in production** — set `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`. Without
  them the sign-in rate limit counts per server instance, so the effective limit with several
  instances is higher than configured.
- **Dual personal surfaces** — kept on purpose: `/users/{id}/performance` is the full Jira
  issue list (PRD Page B); `/performance/people/[id]` is the manager mix (rhythm / SCM /
  quality, Confluence cards, squad peer context). Not a merge candidate; both default to
  the same semester range (`defaultStartDate`) and cross-link to each other, carrying the
  current date range across.
- **Weekly leadership digest** — Settings (enable, Jakarta weekday + hour, Google Chat
  incoming webhook) are in General settings; `GET /api/cron/sync` sends it alongside the
  Jira/SCM sync (Hobby has one cron; default Monday 08:00 WIB, ambers if the configured
  hour can't be delivered). Chat body is short `text` + Cards V2. See
  `docs/superpowers/specs/2026-08-17-weekly-digest-design.md`.
- PRD page model is still Jira Page A/B only — SCM dashboard, Trends, Confluence, GitHub
  mapping, and People are documented here and under `docs/superpowers/`.
