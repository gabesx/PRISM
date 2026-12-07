# Investigation (proposed, not started): Prisma connection recovery after a database restart

Status: **open, separate from PR #230.** Nothing in connection management was changed by that PR (`src/lib/db.ts`, `src/lib/dbPool.ts` are untouched).

## What was observed (local, macOS arm64, Node 24.22.1, Prisma 6.19.3, library engine)
1. After Postgres is **restarted** (`pg_ctl restart`) a **plain `new PrismaClient({ datasourceUrl })`**, with no app code, keeps failing every query with `Server has closed the connection.` for as long as the process lives (8 queries over 2.4 s, default pool and `connection_limit=3`).
2. After **all** backend connections are terminated (`pg_terminate_backend` for every pid), the same happened to both the app's request client and its sync client (`syncDb()`): 12 attempts over ~7 s, zero successes.
3. After **one** pooled connection was terminated, queries kept working (no failures).
4. Not tested: Linux, the production image, the production `connection_limit=10` partition (7 request + 3 sync), longer waits (minutes), Prisma's own reconnect timing.

These are single local observations. They do not show that production behaves this way; they show that the question is open.

## Why it matters
If production behaves like (1)/(2), a database container restart (compose recreate, host reboot ordering, OOM kill of the db) leaves the web and cron-facing processes returning 500s until the **web container is restarted**. The web health check only tests that port 3000 accepts a TCP connection (`docker/docker-compose.yml`), so Docker would not notice. PR #230's backfill fails *cleanly and resumably* in that state (resume cursor, lease expires on its own), but it cannot fix the driver.

## Questions to answer
1. **Restart recovery**: does the production image (Linux, same Prisma and engine binary, `debian/openssl` target) recover after `docker restart performance-db-1`? How long until the first successful query, if ever?
2. **Pool invalidation**: after a failed query on a dead connection, is that connection evicted? Is the whole pool dropped or only the one connection? Does `connection_limit` (3 sync / 7 request) change the answer? Does `pool_timeout` or `connect_timeout` matter?
3. **Transient failures**: for a single dropped connection (idle timeout, `pg_terminate_backend` of one pid), how many failed queries are visible to callers, and does the error code map to what `isTransientDbError` retries (`P1001`, `P1002`, `P1008`, `P1017`, `P2024`, `P2028`, `P2034`)?
4. **Version**: does a newer Prisma 6.x/7.x, or the driver-adapter path (`@prisma/adapter-pg`), change it? Is there a known upstream issue for this version?
5. **Mitigations to compare** (each a separate decision): a health check that runs `SELECT 1` through the app so Docker restarts a wedged web; `$disconnect()` + `$connect()` (or client re-creation) on `P1017` in a shared wrapper; setting `connect_timeout`; the driver-adapter route. Evaluate blast radius (every query path) before touching any of them.

## Proposed method (staging only, or a scratch stack; never the production stack)
- Use a **scratch Docker network** with a throwaway `postgres:17` and the **same web image** as production, started from a tag copy, so Linux behaviour is measured on the real binaries. The shared Colima daemon also runs production: use unique names and a dedicated network, never the production compose project, and never touch existing containers or the Lima SSH master.
- Harness: a script that warms the pool, applies a fault, then issues one query every 250 ms for 5 minutes and records success/failure, error code and latency. Faults: (a) `docker restart` of the db, (b) `pg_terminate_backend` of all, (c) of one, (d) `docker pause`/`unpause` the db for 30 s, (e) network partition via `docker network disconnect`.
- Run for: the plain client, the app's request client, `syncDb()`, with and without `connection_limit`.
- Record Prisma/engine versions and the exact image digest with every result.

## Exit criteria
A written answer to questions 1-3 with measured recovery times on Linux, and a recommendation (health check vs wrapper vs upgrade) for a **separate** PR. Until then the only mitigation in the repo is that long jobs (backfill, sync) fail with a resumable error and expire their own locks.
