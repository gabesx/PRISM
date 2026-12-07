# Neon Postgres vs current Supabase — comparison only

Date: 2026-08-17  
Status: **Stay on Supabase.** No migration this cycle.  
Decision: comparison plan only (chosen 2026-08-17)

## Goal

Decide whether Performance should move from **Supabase Postgres** to **Neon Postgres**. This spec records upsides, downsides, and the work that *would* be required. It does **not** authorize env changes, dumps, or Marketplace provisioning.

## Current state (already Postgres)

The app is **not** MySQL or SQLite. Moving to Neon is a **host swap**, not an ORM or schema rewrite.

| Piece | Today |
| --- | --- |
| ORM | Prisma 6 (`@prisma/client` + `prisma`) |
| Dialect | `provider = "postgresql"` in `prisma/schema.prisma` |
| App URL | `DATABASE_URL` — transaction pooler (Supabase 6543, `?pgbouncer=true`) |
| Migrate URL | `DIRECT_URL` — direct 5432, local `npm run db:migrate` only |
| Runtime client | `src/lib/db.ts` — Prisma singleton, never reads `DIRECT_URL` |
| Deploy | Vercel, region `icn1` (Seoul), Fluid Compute, cron `0 1 * * *` |
| Auth | App JWT + bcrypt in `users` — **not** Supabase Auth |
| Cache | In-process + optional Upstash Redis |
| Files | None on Supabase Storage |
| CI | `prisma generate` + lint/tsc/vitest — **no** live database |

Leaving Supabase does **not** mean replacing auth, realtime, or storage. Those products are unused. The only coupling is **Postgres + PgBouncer connection strings** plus README/`.env.example` comments.

Heavy paths that assume a real Postgres TCP connection:

- Daily Jira/SCM sync and history prune (`$executeRaw` DELETE)
- History-mode load: `SELECT … FROM jira_table_history WHERE id IN (SELECT MAX(id) … GROUP BY issuekey)`
- Other `$queryRaw` (Events, SCM dashboard, person page)
- `jira_table_history` append + star-schema backfill (tens of thousands of rows in production scans)

## Approaches (not implementing)

### A — Host swap, Prisma TCP (smallest future migration)

Keep Prisma. Point `DATABASE_URL` / `DIRECT_URL` at Neon pooled + unpooled hosts. `pg_dump` / `pg_restore` if production data exists.

**Pros:** almost no application code; same migrate story.  
**Cons:** still two URLs + `pgbouncer=true`; Neon region vs Seoul; must turn off scale-to-zero or cron/dashboards cold-start.  
**When to pick:** billing unification, leaving Supabase as a vendor, or ops preference — not because the schema needs Neon.

### B — A plus Neon branches for Vercel preview deploys

Same as A, plus a branch (or snapshot) per preview so PRs do not share prod data.

**Pros:** preview can run `migrate deploy` safely; this repo ships SQL often.  
**Cons:** extra Marketplace/Git integration, env wiring, cost, and a rule for “preview never syncs Jira into a copy of prod secrets.”  
**When to pick:** preview deploys actually need a database (today many pages are mocked in unit tests; a full preview DB is optional).

### C — Stay on Supabase (this cycle) — **chosen**

Keep current pooled/direct split, migrate locally with `DIRECT_URL`, do not run migrate on Vercel build.

**Pros:** zero cutover risk; pooling bugs (`EMAXCONNSESSION`, Direct `P1001`) are already documented and worked around.  
**Cons:** no Neon branches; billing stays split (Vercel + Supabase).  
**When to pick:** no blocking pain on Supabase — **now**.

### Rejected: Neon HTTP driver (`@neondatabase/serverless` + Prisma adapter)

HTTP/WebSocket neon() is a poor fit for this app: long `maxDuration` sync, `$queryRaw` / `$executeRaw`, Prisma transactions, Fluid Compute instance reuse. Do not adopt if a migration happens later. Stay on Prisma’s default TCP engine + Neon **pooled** hostname.

## Upside of Neon (if we moved)

1. **Same SQL.** Existing Prisma schema, migrations under `prisma/migrations/`, and tagged raw SQL keep working.
2. **Vercel Marketplace.** `vercel integration add neon` can inject pooled + unpooled URLs into the project (names vary: `DATABASE_URL` / `DATABASE_URL_UNPOOLED` or `POSTGRES_*`). Unified invoice if that matters.
3. **Branching.** Copy-on-write DB per PR — useful *if* we later want preview = real migrate + seed.
4. **Compute scale.** Can raise CU for sync/history queries without resizing a whole Supabase project (plan-dependent).
5. **PITR / instant restore.** Same class of insurance as Supabase; not a unique reason to move.

## Downside of Neon (for *this* project)

1. **Scale-to-zero.** Default suspend sleeps compute. First request after idle (and the 01:00 UTC cron) pays a cold start. Production would need a non-zero min CU — that is the cost comparison vs current Supabase, not the free-tier sticker.
2. **Region mismatch.** App is pinned to `icn1`. Neon’s usual Asia option is Singapore (`aws-ap-southeast-1`). Extra RTT on every Prisma round-trip. History `GROUP BY issuekey` is already expensive; latency compounds it. Seoul Neon is not a given.
3. **Pooling is not simpler.** Prisma still needs pooled URL with `pgbouncer=true` (and usually `sslmode=require`) plus a **direct** URL for `prisma migrate`. Neon pooler is PgBouncer; you keep the same class of Prisma + pooler issues you already fought on Supabase.
4. **Cutover blast radius.** `settings` holds AES-GCM API tokens; `users` holds password hashes and `session_version`. A partial restore looks “up” but login/sync is broken. Must freeze web sync (`ALLOW_WEB_MIGRATE` / pause cron), dump, restore, verify counts, then flip Vercel env.
5. **No query-layer win.** Neon does not fix Status/Utilisation math, date scope, or cache. Those stay in TypeScript.
6. **CI is unchanged.** Tests do not hit Postgres today; Neon does not make CI safer unless we add a real test database (out of scope, and not Neon-specific).

## What would change later (do not do now)

Application code to **keep** as-is: `src/lib/db.ts`, Prisma models, raw SQL, `vercel-build` = `next build` only (no migrate on Vercel).

Docs/config that **would** change:

| File | Change |
| --- | --- |
| `.env.example` | Drop Supabase 6543/5432 wording; document Neon pooled host (`-pooler`) vs direct, `sslmode=require`, Prisma `pgbouncer=true` on pooled only |
| `README.md` | Deploy steps: Marketplace or console; migrate still **local** via `DIRECT_URL` |
| `prisma/schema.prisma` | Comments only (still `postgresql` + `url` + `directUrl`) |
| Vercel env | Pooled `DATABASE_URL`, unpooled `DIRECT_URL`; never put the pooler URL in `DIRECT_URL` |

Operational steps **if** a future cycle chooses A:

1. Create Neon project; region closest to `icn1`; **min compute > 0** in production.
2. Create role/db; copy connection strings into local `.env` (do not commit).
3. `npx prisma migrate deploy` against empty Neon **or** `pg_dump` (`--no-owner --no-acl`) from Supabase → `pg_restore` / `psql` into Neon, then confirm `_prisma_migrations` is complete (do not replay from zero onto a restored schema).
4. Row-count check: `users`, `jira_issues`, `jira_table_history`, `scm_activities`, `settings`.
5. Point Vercel Production at Neon; one deploy; log in; Settings still decrypts Jira token; trigger a **dry** read (Team Performance) before enabling sync.
6. Keep Supabase read-only until a bake period, then decommission.

Preview branches (approach B) would add: Git/Vercel Neon integration, preview `DATABASE_URL`, a rule that preview **must not** run cron sync against a forked prod, and optional seed-only previews.

## Success criteria for “stay” (this spec)

- No new database provider in production.
- No Prisma adapter, no `@neondatabase/serverless`.
- Connection story remains: pooler for the app, direct for local migrate, `vercel-build` does not migrate.
- This document is the place to reopen the decision (vendor, cost, or preview DBs) without rediscovering the constraints.

## Reopen when

- Supabase pooling/session limits (`EMAXCONNSESSION`) return and cannot be tuned.
- We need per-PR databases for preview `migrate deploy`.
- Org wants a single Vercel Marketplace invoice.
- Neon offers a Seoul (or closer) region **and** we have measured Seoul→Singapore RTT as a real dashboard problem.

Until then: stay on Supabase.
