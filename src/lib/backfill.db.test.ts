import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The performance backfill (jira_table_history → jira_issues star schema) against a real, migrated PostgreSQL. Throwaway database only.
// Everything this file seeds is keyed BF-… (issues) / BF… (dimensions, people) and removed afterwards, so it can share the database with the other
// suites. The whole-table walk reads every history row in the database (as it always did), which is why the assertions look at BF-… rows only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the backfill database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma, syncDb } = await import("@/lib/db");
const { runBackfillFromHistory, BackfillAlreadyRunningError, BackfillBatchError, isTransientDbError, takeWithinBudget, BACKFILL_LEASE_KEY } = await import("@/lib/backfill");
const { runLegacyBackfillFromHistory } = await import("@/lib/backfillLegacy.fixture");

const key = (n: number) => `BF-${String(n).padStart(6, "0")}`;

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM jira_table_history WHERE issuekey LIKE 'BF-%'`);
  await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS bf_fail ON jira_issues`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS bf_fail_fn()`);
  await prisma.$executeRawUnsafe(`DELETE FROM settings WHERE key = 'performance.backfill_lease'`);
}

/** `issues` issues with `snapshots` snapshots each, built in SQL (fast at 10k+ issues). The LAST snapshot of each issue is its latest. */
async function seed(issues: number, snapshots: number, opts: { from?: number; payloadBytes?: number } = {}) {
  const from = opts.from ?? 1;
  await prisma.$executeRawUnsafe(
    `INSERT INTO jira_table_history (issuekey, summary, created_date, updated_date, issuetype, status, priority, severity, project, service, parent, labels,
        story_points, assignee, engineer_assignee, reporter, sprint, sprint_count_raw, raw_payload, synced_at)
     SELECT 'BF-' || lpad(i::text, 6, '0'), 'Summary of the issue number ' || i || ' ' || repeat('lorem ipsum ', 12) || s,
        now() - interval '30 days', now() - ((${snapshots} - s) || ' minutes')::interval, 'BFTask', (ARRAY['BF To Do','BF In Progress','BF Done'])[1 + ((i + s) % 3)],
        'BFMedium', 'BFMinor', 'BFP' || (i % 20), 'BFS' || (i % 7), CASE WHEN i % 5 = 0 THEN 'BF-P' || (i % 50) END, 'a,b,c',
        (i % 8)::float, '{"accountId":"bf-acc-' || (i % 300) || '","displayName":"BF User ' || (i % 300) || '"}',
        CASE WHEN i % 4 = 0 THEN 'BF Engineer ' || (i % 30) END, 'BF Reporter ' || (i % 40), 'Sprint ' || (i % 50), (1 + i % 3)::text,
        repeat('x', ${opts.payloadBytes ?? 1500}), now() - ((${snapshots} - s) || ' minutes')::interval
     FROM generate_series(${from}, ${from + issues - 1}) i, generate_series(1, ${snapshots}) s`
  );
}

type Row = Record<string, unknown>;
/** The BF-… star-schema rows, ids and bookkeeping timestamps dropped, dimension/person ids resolved to their names so two runs compare on meaning. */
async function star(): Promise<Row[]> {
  return prisma.$queryRawUnsafe<Row[]>(`
    SELECT i.issue_key, i.summary, i.created_date, i.updated_date, i.resolution_date, p.name AS project, t.name AS issue_type, s.name AS status, pr.name AS priority,
      sv.name AS severity, svc.name AS service, a.name AS assignee, e.name AS engineer, te.name AS tester, o.name AS owner, r.name AS reporter,
      i.story_point, i.estimated_story_point, i.sprint_count, i.in_progress_duration_seconds::text AS in_progress, i.parent_key, i.parent_summary, i.parent_type, i.labels, i.deleted_at
    FROM jira_issues i
      LEFT JOIN jira_projects p ON p.id = i.project_id LEFT JOIN jira_issue_types t ON t.id = i.issue_type_id LEFT JOIN jira_statuses s ON s.id = i.status_id
      LEFT JOIN jira_priorities pr ON pr.id = i.priority_id LEFT JOIN jira_severities sv ON sv.id = i.severity_id LEFT JOIN jira_services svc ON svc.id = i.service_id
      LEFT JOIN jira_users a ON a.id = i.assignee_id LEFT JOIN jira_users e ON e.id = i.engineer_id LEFT JOIN jira_users te ON te.id = i.tester_id
      LEFT JOIN jira_users o ON o.id = i.owner_id LEFT JOIN jira_users r ON r.id = i.reporter_id
    WHERE i.issue_key LIKE 'BF-%' ORDER BY i.issue_key`);
}
/**
 * `--reset` archives rows database-wide, so a test that runs it must put EVERY archive flag back exactly as it found it, in both directions
 * (a row another suite had archived on purpose stays archived; a row it archived comes back). Rows created during the test are not touched.
 */
const ARCHIVE_TABLES = ["jira_issues", "jira_projects", "jira_issue_types", "jira_priorities", "jira_severities", "jira_services"];
async function snapshotArchiveState(): Promise<() => Promise<void>> {
  const snap = new Map<string, { ids: number[]; at: (string | null)[] }>();
  for (const t of ARCHIVE_TABLES) {
    const rows = await prisma.$queryRawUnsafe<{ id: number; at: string | null }[]>(`SELECT id, to_char(deleted_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS at FROM ${t}`);
    snap.set(t, { ids: rows.map((r) => r.id), at: rows.map((r) => r.at) });
  }
  return async () => {
    for (const [t, { ids, at }] of snap) {
      const nullIds = ids.filter((_, i) => at[i] === null);
      const setIds = ids.filter((_, i) => at[i] !== null);
      const setAt = at.filter((x): x is string => x !== null);
      if (nullIds.length) await prisma.$executeRawUnsafe(`UPDATE ${t} SET deleted_at = NULL WHERE id = ANY($1::int[]) AND deleted_at IS NOT NULL`, nullIds);
      if (setIds.length) await prisma.$executeRawUnsafe(`UPDATE ${t} x SET deleted_at = v.at FROM (SELECT unnest($1::int[]) AS id, unnest($2::text[])::timestamp AS at) v WHERE x.id = v.id AND x.deleted_at IS DISTINCT FROM v.at`, setIds, setAt);
    }
  };
}

const countStar = async () => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM jira_issues WHERE issue_key LIKE 'BF-%'`))[0].n);
const audits = () => prisma.auditLog.findMany({ where: { action: { in: ["performance.backfill", "performance.backfill_reset"] } }, orderBy: { id: "desc" }, take: 5 });

beforeAll(wipe);
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined); // the run's structured progress lines
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await wipe();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await wipe();
  await prisma.$executeRawUnsafe(`DELETE FROM jira_projects WHERE name LIKE 'BFP%'`).catch(() => undefined);
  await prisma.$executeRawUnsafe(`DELETE FROM jira_users WHERE name LIKE 'BF %'`).catch(() => undefined);
  await prisma.$disconnect();
});

describe("backfill: correctness", () => {
  it("small backfill: the latest snapshot of each issue wins and the result counts are right", async () => {
    await seed(5, 3);
    const r = await runBackfillFromHistory(null, { issueBatchSize: 2 });
    expect(r).toMatchObject({ completed: true, nextCursor: null, batches: expect.any(Number) });
    const rows = await star();
    expect(rows).toHaveLength(5);
    // snapshot 3 of 3 is the latest: status = ARRAY[1 + ((i + 3) % 3)] → for i=1: index 2 = 'BF In Progress'
    expect(rows[0]).toMatchObject({ issue_key: key(1), status: "BF In Progress", project: "BFP1", priority: "BFMedium" });
    expect(String(rows[0].summary)).toMatch(/number 1 .* 3$/); // the summary ends with the snapshot number
    expect(r.issuesProcessed).toBeGreaterThanOrEqual(5); // the walk also reads other suites' history rows, as it always did
  });

  it("walks in several batches and produces the same rows as one big batch", async () => {
    await seed(53, 2);
    const seen: number[] = [];
    await runBackfillFromHistory(null, { issueBatchSize: 7, onBatch: (b) => { seen.push(b.batch); } });
    const small = await star();
    expect(seen.length).toBeGreaterThanOrEqual(8); // 53 issues / 7 per batch
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null, { issueBatchSize: 1000 });
    expect(await star()).toEqual(small);
  });

  it("empty history: a scoped run for issues with no snapshots does nothing; an empty key list is a no-op", async () => {
    expect(await runBackfillFromHistory(null, { issueKeys: [] })).toEqual({ issuesProcessed: 0, issuesWritten: 0, usersUpserted: 0 });
    const r = await runBackfillFromHistory(null, { issueKeys: [key(1), key(2)] });
    expect(r).toEqual({ issuesProcessed: 0, issuesWritten: 0, usersUpserted: 0 });
    expect(await countStar()).toBe(0);
  });

  it("scoped run: only the given issues, in batches, and the result keeps its old shape", async () => {
    await seed(30, 2);
    const r = await runBackfillFromHistory(null, { issueKeys: [key(3), key(4), key(5), key(3)], issueBatchSize: 2 });
    expect(r).toEqual({ issuesProcessed: 3, issuesWritten: 3, usersUpserted: expect.any(Number) });
    expect((await star()).map((x) => x.issue_key)).toEqual([key(3), key(4), key(5)]);
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).not.toHaveProperty("runId"); // a scoped audit row is exactly what it always was
  });

  it("duplicate snapshots (same synced_at) pick the highest id, and a rerun is idempotent: nothing is written, nothing is touched", async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO jira_table_history (issuekey, summary, status, project, synced_at) VALUES
         ('BF-000001', 'older', 'BF To Do', 'BFP1', now() - interval '2 hours'),
         ('BF-000001', 'twin A', 'BF To Do', 'BFP1', '2026-01-01T00:00:00Z'),
         ('BF-000001', 'twin B', 'BF Done', 'BFP1', '2026-01-01T00:00:00Z'),
         ('BF-000001', 'twin B', 'BF Done', 'BFP1', '2026-01-01T00:00:00Z')`
    );
    // the 2026-01-01 twins are older than "2 hours ago" is false (today is later), so the latest by synced_at is 'older'… make the order explicit:
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET synced_at = now() WHERE issuekey = 'BF-000001' AND summary = 'twin B'`);
    const first = await runBackfillFromHistory(null);
    expect((await star())[0]).toMatchObject({ summary: "twin B", status: "BF Done" });
    const before = await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-000001" } });
    const second = await runBackfillFromHistory(null);
    expect(second.issuesWritten).toBe(0);
    expect(first.issuesWritten).toBeGreaterThanOrEqual(1);
    expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-000001" } }))!.updatedAt).toEqual(before!.updatedAt);
  });

  it("matches the previous implementation: the same star schema from identical, varied fixtures", async () => {
    // varied on purpose: person JSON blobs and plain names, null fields, sprint counts in three shapes, parents, multiple snapshots with changes
    await seed(400, 4);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET assignee = NULL WHERE issuekey LIKE 'BF-0001%'`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET sprint_count_raw = '["a","b"]' WHERE issuekey LIKE 'BF-0002%'`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET sprint_count_raw = NULL, sprint = 'S1, S2, S3' WHERE issuekey LIKE 'BF-0003%'`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET sprint_count_raw = 'x', sprint = NULL, labels = NULL, parent = 'BF-P1', parent_summary = 'p', parent_type = 'Epic' WHERE issuekey LIKE 'BF-0004%'`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET reporter = '{"displayName":"BF Blob Only"}', owner = 'BF Owner' WHERE issuekey LIKE 'BF-0005%'`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET summary = NULL, created_date = NULL, updated_date = NULL WHERE issuekey = 'BF-000006' AND synced_at > now() - interval '2 minutes'`);

    await runLegacyBackfillFromHistory(null);
    const legacy = await star();
    expect(legacy).toHaveLength(400);
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null, { issueBatchSize: 37, historyBatchSize: 50 });
    expect(await star()).toEqual(legacy);
    // and a rerun of the NEW implementation over the OLD one's output writes nothing: they agree on every column the diff looks at
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runLegacyBackfillFromHistory(null);
    const rerun = await runBackfillFromHistory(null);
    expect(await star()).toEqual(legacy);
    expect(rerun.issuesWritten).toBe(0);
  });
});

describe("backfill: scale", () => {
  it("backfills 10,000 issues in bounded batches and a rerun writes nothing", async () => {
    await seed(10_000, 3);
    const heapStart = process.memoryUsage().heapUsed;
    let peak = 0;
    let batches = 0;
    const r = await runBackfillFromHistory(null, {
      onBatch: () => {
        batches++;
        peak = Math.max(peak, process.memoryUsage().heapUsed);
      },
    });
    expect(r.completed).toBe(true);
    expect(await countStar()).toBe(10_000);
    expect(batches).toBeGreaterThanOrEqual(50); // 10,000 / 200
    // bounded: nothing close to "the whole table" (30,000 snapshot rows) was ever held at once
    expect(peak - heapStart).toBeLessThan(150 * 1024 * 1024);
    const again = await runBackfillFromHistory(null);
    expect(again.issuesWritten).toBe(0);
  }, 180_000);

  it("a large history (few issues, very many snapshots each) still reads one row per issue", async () => {
    await seed(200, 300); // 60,000 snapshot rows
    const r = await runBackfillFromHistory(null);
    expect(r.completed).toBe(true);
    expect(await countStar()).toBe(200);
    expect((await star())[0].summary).toMatch(/ 300$/); // the 300th snapshot
  }, 180_000);

  it("memory stays flat as the dataset grows 10x, while the previous implementation grows with it", async () => {
    const gc = (globalThis as { gc?: () => void }).gc;
    const measure = async (run: () => Promise<unknown>) => {
      gc?.();
      const base = process.memoryUsage().heapUsed;
      let peak = base;
      const sample = () => (peak = Math.max(peak, process.memoryUsage().heapUsed));
      const t = setInterval(sample, 5);
      try {
        await run();
      } finally {
        clearInterval(t);
      }
      sample();
      return peak - base;
    };
    const sizes = [2_000, 20_000];
    const next: number[] = [];
    const legacy: number[] = [];
    for (const n of sizes) {
      await wipe();
      await seed(n, 4, { payloadBytes: 200 });
      next.push(await measure(() => runBackfillFromHistory(null, { onBatch: () => undefined })));
      await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
      legacy.push(await measure(() => runLegacyBackfillFromHistory(null)));
    }
    const mb = (b: number) => Math.round(b / 1024 / 1024);
    process.stdout.write(`\nbackfill memory (peak heap growth, MB) — new: ${next.map(mb)} | previous: ${legacy.map(mb)} for ${sizes} issues × 4 snapshots\n`);
    // the new one does not scale with the table: 10x the data may not even double it (plus a small allowance for noise)
    expect(next[1]).toBeLessThan(Math.max(next[0], 30 * 1024 * 1024) * 2 + 25 * 1024 * 1024); // (a baseline sample can read ~0 when the GC just ran)
    expect(next[1]).toBeLessThan(120 * 1024 * 1024);
    // the previous one does scale with it, and is far above the new one at the large size
    expect(legacy[1]).toBeGreaterThan(legacy[0] * 2);
    expect(legacy[1]).toBeGreaterThan(next[1] * 2);
  }, 300_000);
});

describe("backfill: failure, retry and resume", () => {
  async function failOn(issueKey: string) {
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION bf_fail_fn() RETURNS trigger AS $$ BEGIN IF NEW.issue_key = '${issueKey}' THEN RAISE EXCEPTION 'bf injected failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`
    );
    await prisma.$executeRawUnsafe(`CREATE TRIGGER bf_fail BEFORE INSERT OR UPDATE ON jira_issues FOR EACH ROW EXECUTE FUNCTION bf_fail_fn()`);
  }
  const stopFailing = async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS bf_fail ON jira_issues`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS bf_fail_fn()`);
  };

  it("a batch that fails midway leaves NOTHING of itself behind; earlier batches stay; the error and audit row carry the resume cursor", async () => {
    await seed(20, 2);
    await failOn(key(13)); // inside the 3rd batch of 5 (11..15)
    const err = await runBackfillFromHistory(null, { issueBatchSize: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(err.lastCursor).toBe(key(10)); // batches 1 and 2 are committed
    // atomic: the failing batch wrote none of 11..15, even though 11 and 12 came before 13 in it
    expect((await star()).map((r) => r.issue_key)).toEqual(Array.from({ length: 10 }, (_, i) => key(i + 1)));
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).toMatchObject({ failed: true, completed: false, nextCursor: key(10), issuesWritten: 10 });

    // resume from the cursor: only the rest is processed, and the end state equals a clean full run
    await stopFailing();
    const resumed = await runBackfillFromHistory(null, { issueBatchSize: 5, resumeAfter: err.lastCursor });
    expect(resumed.completed).toBe(true);
    const afterResume = await star();
    expect(afterResume).toHaveLength(20);
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null);
    expect(await star()).toEqual(afterResume);
  });

  it("the single-flight guard is released after a failure, so a retry is not locked out", async () => {
    await seed(6, 1);
    await failOn(key(2));
    await expect(runBackfillFromHistory(null, { issueBatchSize: 2 })).rejects.toBeInstanceOf(BackfillBatchError);
    await stopFailing();
    await expect(runBackfillFromHistory(null)).resolves.toMatchObject({ completed: true });
  });

  it("retries a transient database error (dropped connection) and finishes; a permanent error is not retried", async () => {
    await seed(12, 1);
    const real = syncDb().$transaction.bind(syncDb());
    let calls = 0;
    const spy = vi.spyOn(syncDb(), "$transaction").mockImplementation(((...args: unknown[]) => {
      calls++;
      if (calls === 1) return Promise.reject(Object.assign(new Error("Server has closed the connection."), { code: "P1017" }));
      return (real as (...a: unknown[]) => unknown)(...args);
    }) as never);
    const r = await runBackfillFromHistory(null, { issueBatchSize: 6 });
    expect(r.completed).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(3); // the failed attempt, its retry, and the next batch
    expect(await countStar()).toBe(12);
    spy.mockRestore();

    await wipe();
    await seed(3, 1);
    let permanent = 0;
    vi.spyOn(syncDb(), "$transaction").mockImplementation((() => {
      permanent++;
      return Promise.reject(Object.assign(new Error("unique constraint"), { code: "P2002" }));
    }) as never);
    await expect(runBackfillFromHistory(null)).rejects.toBeInstanceOf(BackfillBatchError);
    expect(permanent).toBe(1); // not retried
  });

  it("a dropped connection on ANY database call of the run (paging, heartbeat, batch reads, audit) is retried, not only the batch write", async () => {
    await seed(60, 1);
    const real = syncDb().$queryRaw.bind(syncDb());
    let n = 0;
    const failAt = new Set([2, 3, 6, 11]); // paging, heartbeat, a batch read, a later page
    vi.spyOn(syncDb(), "$queryRaw").mockImplementation(((...a: unknown[]) => {
      n++;
      if (failAt.has(n)) return Promise.reject(Object.assign(new Error("Server has closed the connection."), { code: "P1017" }));
      return (real as (...x: unknown[]) => unknown)(...a);
    }) as never);
    const r = await runBackfillFromHistory(null, { issueBatchSize: 10 });
    expect(r.completed).toBe(true);
    expect(n).toBeGreaterThan(12);
    expect(await countStar()).toBe(60);
    const retries = (console.warn as unknown as { mock: { calls: string[][] } }).mock.calls.filter((c) => String(c[0]).includes('"event":"retry"'));
    expect(retries.length).toBe(4);
    expect(await prisma.$queryRawUnsafe(`SELECT 1 FROM settings WHERE key = 'performance.backfill_lease'`)).toEqual([]); // and the lease is released
  });

  it("a failure outside the batch body is still resumable: BackfillBatchError with the cursor, never a bare driver error", async () => {
    await seed(30, 1);
    const real = syncDb().$queryRaw.bind(syncDb());
    let n = 0;
    vi.spyOn(syncDb(), "$queryRaw").mockImplementation(((...a: unknown[]) => {
      n++;
      if (n >= 9) return Promise.reject(Object.assign(new Error("syntax error"), { code: "P2010" })); // permanent, from the paging query of a later batch
      return (real as (...x: unknown[]) => unknown)(...a);
    }) as never);
    const err = await runBackfillFromHistory(null, { issueBatchSize: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(err.lastCursor).toMatch(/^BF-\d{6}$/);
  });

  it("classifies transient and permanent errors", () => {
    for (const code of ["P1001", "P1017", "P2024", "P2034"]) expect(isTransientDbError({ code })).toBe(true);
    expect(isTransientDbError(new Error("deadlock detected"))).toBe(true);
    expect(isTransientDbError({ code: "P2002" })).toBe(false);
    expect(isTransientDbError(new Error("syntax error"))).toBe(false);
    expect(isTransientDbError(null)).toBe(false);
  });

  it("a run cut by its deadline returns a cursor, and chaining the calls ends in the same state as one run", async () => {
    await seed(25, 2);
    let calls = 0;
    let cursor: string | null = null;
    for (;;) {
      calls++;
      const r: Awaited<ReturnType<typeof runBackfillFromHistory>> = await runBackfillFromHistory(null, { issueBatchSize: 4, resumeAfter: cursor, deadlineAt: Date.now() - 1 });
      if (r.completed) break;
      expect(r.nextCursor).toBeTruthy();
      expect(r.nextCursor).not.toBe(cursor); // every call makes progress, even with a deadline already past
      cursor = r.nextCursor!;
      expect(calls).toBeLessThan(500);
    }
    expect(calls).toBeGreaterThan(5);
    const chained = await star();
    expect(chained).toHaveLength(25);
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null);
    expect(await star()).toEqual(chained);
  });

  it("two simultaneous whole-table requests: one runs, the other is refused, and nothing is duplicated", async () => {
    await seed(300, 2);
    const results = await Promise.allSettled([runBackfillFromHistory(null, { issueBatchSize: 10 }), runBackfillFromHistory(null, { issueBatchSize: 10 })]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected" && (r.reason as Error) instanceof BackfillAlreadyRunningError);
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(await countStar()).toBe(300);
    // the flag is released: a later run goes through
    await expect(runBackfillFromHistory(null)).resolves.toMatchObject({ completed: true });
  });

  it("a scoped run is never refused while a whole-table run is in flight (the routine post-sync call must not wait)", async () => {
    await seed(200, 1);
    const [whole, scoped] = await Promise.all([runBackfillFromHistory(null, { issueBatchSize: 10 }), runBackfillFromHistory(null, { issueKeys: [key(1), key(2)] })]);
    expect(whole.completed).toBe(true);
    expect(scoped.issuesProcessed).toBe(2);
    expect(await countStar()).toBe(200);
  });
});

describe("backfill: --reset", () => {
  async function withRestore<T>(fn: () => Promise<T>): Promise<T> {
    const restore = await snapshotArchiveState();
    try {
      return await fn();
    } finally {
      await restore();
    }
  }

  it("archives an issue that has no snapshot, only when the whole table was walked, and keeps the ones that do", async () => {
    await seed(10, 2);
    await prisma.jiraIssue.create({ data: { issueKey: "BF-ORPHAN", summary: "no snapshots" } });
    await withRestore(async () => {
      // cut run: the walk is not finished, so nothing may be archived yet
      const cut = await runBackfillFromHistory(null, { reset: true, issueBatchSize: 3, deadlineAt: Date.now() - 1 });
      expect(cut.completed).toBe(false);
      expect(cut.issuesArchived).toBeUndefined();
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-ORPHAN" } }))!.deletedAt).toBeNull();

      const full = await runBackfillFromHistory(null, { reset: true, resumeAfter: cut.nextCursor });
      expect(full.completed).toBe(true);
      expect(full.issuesArchived).toBeGreaterThanOrEqual(1);
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-ORPHAN" } }))!.deletedAt).not.toBeNull();
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: key(1) } }))!.deletedAt).toBeNull();
    });
  });

  it("archives exactly what the previous implementation archived (same issues, same dimension rows, same counts), starting from an identical state", async () => {
    await seed(10, 1);
    await prisma.jiraIssue.create({ data: { issueKey: "BF-ORPHAN", summary: "no snapshots" } });
    await runBackfillFromHistory(null); // creates the issues and the BF dimension rows, so both runs below start from the same state
    const dims = ["jira_projects", "jira_issue_types", "jira_priorities", "jira_severities", "jira_services"];
    const outcome = async (run: () => Promise<{ issuesArchived?: number; dimensionsArchived?: number }>) => {
      const r = await run();
      const issues = (await prisma.$queryRawUnsafe<{ issue_key: string }[]>(`SELECT issue_key FROM jira_issues WHERE deleted_at IS NOT NULL AND issue_key LIKE 'BF-%' ORDER BY 1`)).map((x) => x.issue_key);
      const archivedDims: string[] = [];
      for (const t of dims) archivedDims.push(...(await prisma.$queryRawUnsafe<{ id: number }[]>(`SELECT id FROM ${t} WHERE deleted_at IS NOT NULL ORDER BY id`)).map((x) => `${t}:${x.id}`));
      return { issues, archivedDims, counts: { issues: r.issuesArchived, dims: r.dimensionsArchived } };
    };
    await withRestore(async () => {
      const sameStart = await snapshotArchiveState(); // the exact state both implementations start from
      const a = await outcome(() => runLegacyBackfillFromHistory(null, { reset: true }));
      await sameStart();
      const b = await outcome(() => runBackfillFromHistory(null, { reset: true }));
      expect(b).toEqual(a);
      expect(b.issues).toContain("BF-ORPHAN");
    });
  });
});

describe("backfill: the database lease (replicas, overlapping deploys, crashes)", () => {
  const lease = async () => (await prisma.$queryRawUnsafe<{ value: string }[]>(`SELECT value FROM settings WHERE key = '${BACKFILL_LEASE_KEY}'`))[0]?.value;
  const setLease = (owner: string, msFromNow: number) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO settings (key, value, updated_at) VALUES ('${BACKFILL_LEASE_KEY}', jsonb_build_object('owner', '${owner}'::text, 'expiresAt', (extract(epoch from clock_timestamp()) * 1000)::bigint + ${msFromNow})::text, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    );

  it("another holder's live lease (another replica, or the old process of an overlapping deploy) refuses the run, writes nothing, and is left intact", async () => {
    await seed(10, 1);
    await setLease("other-replica", 60_000);
    await expect(runBackfillFromHistory(null)).rejects.toBeInstanceOf(BackfillAlreadyRunningError);
    expect(await countStar()).toBe(0);
    expect(await lease()).toContain("other-replica"); // the refused run did not delete or steal it
  });

  it("an expired lease (its holder was killed) is taken over, and the lease is gone after the run", async () => {
    await seed(10, 1);
    await setLease("killed-process", -1000);
    await expect(runBackfillFromHistory(null)).resolves.toMatchObject({ completed: true });
    expect(await lease()).toBeUndefined();
  });

  it("a malformed lease row does not lock the backfill out forever", async () => {
    await seed(3, 1);
    await prisma.$executeRawUnsafe(`INSERT INTO settings (key, value, updated_at) VALUES ('${BACKFILL_LEASE_KEY}', '"garbage"', now()) ON CONFLICT (key) DO UPDATE SET value = '"garbage"'`);
    await expect(runBackfillFromHistory(null)).resolves.toMatchObject({ completed: true });
  });

  it("releases the lease after success, after a failed batch, and after a cut run", async () => {
    await seed(12, 1);
    await runBackfillFromHistory(null);
    expect(await lease()).toBeUndefined();
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null, { issueBatchSize: 2, deadlineAt: Date.now() - 1 });
    expect(await lease()).toBeUndefined();
    vi.spyOn(syncDb(), "$transaction").mockRejectedValue(Object.assign(new Error("nope"), { code: "P2002" }));
    await expect(runBackfillFromHistory(null)).rejects.toBeInstanceOf(BackfillBatchError);
    expect(await lease()).toBeUndefined();
  });

  it("the heartbeat keeps the lease past its ttl while batches keep completing, so a second request stays refused for the whole run", async () => {
    await seed(40, 1);
    const refusals: unknown[] = [];
    const start = Date.now();
    const r = await runBackfillFromHistory(null, {
      issueBatchSize: 10,
      leaseTtlMs: 1000,
      onBatch: async () => {
        await new Promise((res) => setTimeout(res, 600));
        refusals.push(await runBackfillFromHistory(null).catch((e) => e));
      },
    });
    expect(Date.now() - start).toBeGreaterThan(2000); // well past the 1 s ttl
    expect(r.completed).toBe(true);
    expect(refusals.length).toBe(4);
    for (const x of refusals) expect(x).toBeInstanceOf(BackfillAlreadyRunningError);
  });

  it("a run that lost its lease (stalled past the ttl, another run took over) stops before the next batch and does not touch the new holder's lease", async () => {
    await seed(30, 1);
    const err = await runBackfillFromHistory(null, {
      issueBatchSize: 5,
      onBatch: async (b) => {
        if (b.batch === 2) await setLease("the-new-holder", 60_000); // someone took over while this run was stalled
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(String(err.message)).toContain("lease was lost");
    expect(err.lastCursor).toBe(key(10)); // batches 1 and 2 are committed, nothing after
    expect(await countStar()).toBe(10);
    expect(await lease()).toContain("the-new-holder");
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).toMatchObject({ failed: true, completed: false, nextCursor: key(10) });
  });

  it("routine post-sync (scoped) runs ignore the lease completely, even while another holder has it", async () => {
    await seed(20, 1);
    await setLease("other-replica", 60_000);
    const r = await runBackfillFromHistory(null, { issueKeys: [key(1), key(2), key(3)] });
    expect(r.issuesProcessed).toBe(3);
    expect(await lease()).toContain("other-replica");
  });
});

describe("backfill: the set-based update equals the previous implementation", () => {
  it("the update path (existing rows changed by new snapshots) produces exactly what a fresh run of the old code would", async () => {
    await seed(300, 2);
    await runBackfillFromHistory(null, { issueBatchSize: 40 }); // star rows exist now, so the next run takes the UPDATE path
    // awkward values: quotes, unicode, newlines, empty vs null, fractional points, null dates, a revived (soft-deleted) issue
    await prisma.$executeRawUnsafe(
      `INSERT INTO jira_table_history (issuekey, summary, status, project, issuetype, priority, severity, service, labels, story_points, story_point_estimate, created_date, updated_date, resolved_date, assignee, parent, parent_summary, sprint_count_raw, synced_at)
       SELECT issuekey, CASE WHEN n % 7 = 0 THEN NULL WHEN n % 7 = 1 THEN '' ELSE 'He said "hi" \\ it''s ünïcödé 日本語 ✓' || E'\n' || 'line2 ' || issuekey END,
              (ARRAY['BF To Do','BF In Progress','BF Done'])[1 + n % 3], 'BFP' || (n % 5), 'BFTask', 'BFMedium', 'BFMinor', 'BFS' || (n % 3),
              CASE WHEN n % 4 = 0 THEN '' ELSE 'x,y,z' END, (n % 13) * 0.25, CASE WHEN n % 5 = 0 THEN NULL ELSE 3.5 END,
              CASE WHEN n % 6 = 0 THEN NULL ELSE now() - interval '40 days' END, CASE WHEN n % 3 = 0 THEN NULL ELSE now() END, CASE WHEN n % 2 = 0 THEN now() END,
              CASE WHEN n % 8 = 0 THEN NULL ELSE '{"accountId":"bf-acc-' || (n % 11) || '","displayName":"BF User ' || (n % 11) || '"}' END,
              CASE WHEN n % 9 = 0 THEN 'BF-P9' END, CASE WHEN n % 9 = 0 THEN 'Parent "nine"' END, CASE WHEN n % 3 = 0 THEN '["a"]' ELSE '2' END, now() + interval '1 minute'
       FROM (SELECT issuekey, row_number() OVER (ORDER BY issuekey) AS n FROM (SELECT DISTINCT issuekey FROM jira_table_history WHERE issuekey LIKE 'BF-%') d) t`
    );
    await prisma.$executeRawUnsafe(`UPDATE jira_issues SET deleted_at = now() WHERE issue_key IN ('${key(1)}', '${key(2)}')`);
    const stale = (await star()).length;
    const r = await runBackfillFromHistory(null, { issueBatchSize: 50 });
    expect(stale).toBe(300);
    expect(r.issuesWritten).toBeGreaterThan(250); // the UPDATE path did the work
    const viaUpdate = await star();
    expect(viaUpdate.find((x) => x.issue_key === key(1))!.deleted_at).toBeNull(); // revived, as the per-issue update did

    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runLegacyBackfillFromHistory(null); // the old code, from scratch, over the same history
    expect(viaUpdate).toEqual(await star());
  });
});

describe("backfill: large rows and the byte budget", () => {
  it("takeWithinBudget stops a batch early, always takes at least one key, and tolerates keys with no snapshot", () => {
    const bytes = new Map([["a", 400], ["b", 400], ["c", 400], ["d", 5_000]]);
    expect(takeWithinBudget(["a", "b", "c"], bytes, 1000)).toBe(2);
    expect(takeWithinBudget(["a", "b", "c"], bytes, 5000)).toBe(3);
    expect(takeWithinBudget(["d", "a"], bytes, 1000)).toBe(1); // one oversized issue goes alone
    expect(takeWithinBudget(["x", "y", "a"], bytes, 1000)).toBe(3); // unknown keys cost nothing
    expect(takeWithinBudget(["a"], bytes, 1)).toBe(1);
  });

  it("big rows split into smaller batches without skipping or repeating an issue, and the result is the same as without a budget", async () => {
    await seed(40, 2);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET chart_time_in_status = repeat('z', 300000) WHERE issuekey LIKE 'BF-%' AND synced_at = (SELECT max(synced_at) FROM jira_table_history h2 WHERE h2.issuekey = jira_table_history.issuekey)`);
    const sizes: number[] = [];
    let last = 0;
    await runBackfillFromHistory(null, { issueBatchSize: 40, rowByteBudget: 1_000_000, onBatch: (b) => { sizes.push(b.processed - last); last = b.processed; } });
    const small = await star();
    expect(small).toHaveLength(40);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4); // 1 MB budget / 300 KB rows = 3 per batch (the other suites' tiny rows ride along)
    expect(sizes.length).toBeGreaterThanOrEqual(10);
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    await runBackfillFromHistory(null, { rowByteBudget: 256 * 1024 * 1024 });
    expect(await star()).toEqual(small);
  });

  it("one issue with 20,000 snapshots reads a single row, and the memory stays small", async () => {
    await seed(1, 20_000, { payloadBytes: 2000 });
    await seed(30, 1, { from: 2 });
    const heap0 = process.memoryUsage().heapUsed;
    let peak = heap0;
    const r = await runBackfillFromHistory(null, { onBatch: () => { peak = Math.max(peak, process.memoryUsage().heapUsed); } });
    expect(r.completed).toBe(true);
    expect((await star())[0].summary).toMatch(/ 20000$/);
    expect(peak - heap0).toBeLessThan(60 * 1024 * 1024);
  }, 120_000);
});

describe("backfill: audit rows tell the truth about incomplete and failed runs", () => {
  it("a finished run says completed with no cursor; a cut run says not completed with its cursor; each has its own run id", async () => {
    await seed(9, 1);
    const cut = await runBackfillFromHistory(null, { issueBatchSize: 3, deadlineAt: Date.now() - 1 });
    const full = await runBackfillFromHistory(null, { issueBatchSize: 3 });
    const [fullAudit, cutAudit] = (await audits()).map((a) => JSON.parse(a.details ?? "{}"));
    expect(cutAudit).toMatchObject({ completed: false, nextCursor: cut.nextCursor, batches: 1, runId: cut.runId });
    expect(fullAudit).toMatchObject({ completed: true, nextCursor: null, runId: full.runId });
    expect(cut.runId).not.toBe(full.runId);
    expect(cutAudit).not.toHaveProperty("failed");
  });

  it("a failure after the last batch (the reset step) is a failed audit row whose cursor resumes straight into the reset", async () => {
    await seed(6, 1);
    await prisma.jiraIssue.create({ data: { issueKey: "BF-ORPHAN", summary: "no snapshots" } });
    const restore = await snapshotArchiveState();
    try {
      // the reset is the one transaction opened with a 120 s timeout: fail exactly that one, permanently
      const real = syncDb().$transaction.bind(syncDb());
      vi.spyOn(syncDb(), "$transaction").mockImplementation(((...args: unknown[]) =>
        (args[1] as { timeout?: number } | undefined)?.timeout === 120_000 ? Promise.reject(new Error("archive failed")) : (real as (...a: unknown[]) => unknown)(...args)) as never);
      const err = await runBackfillFromHistory(null, { reset: true, issueBatchSize: 3 }).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      const [a] = await audits();
      expect(JSON.parse(a.details ?? "{}")).toMatchObject({ failed: true, completed: false }); // honest: the reset did NOT happen
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-ORPHAN" } }))!.deletedAt).toBeNull();
      vi.restoreAllMocks();
      const again = await runBackfillFromHistory(null, { reset: true });
      expect(again.completed).toBe(true);
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-ORPHAN" } }))!.deletedAt).not.toBeNull();
    } finally {
      await restore();
    }
  });
});

describe("backfill: fencing a stale lease holder", () => {
  const leaseRow = async () => (await prisma.$queryRawUnsafe<{ value: string }[]>(`SELECT value FROM settings WHERE key = '${BACKFILL_LEASE_KEY}'`))[0]?.value;
  const setLease = (owner: string, msFromNow: number) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO settings (key, value, updated_at) VALUES ('${BACKFILL_LEASE_KEY}', jsonb_build_object('owner', '${owner}'::text, 'expiresAt', (extract(epoch from clock_timestamp()) * 1000)::bigint + ${msFromNow})::text, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    );
  const expireLease = () => prisma.$executeRawUnsafe(`UPDATE settings SET value = jsonb_set(value::jsonb, '{expiresAt}', '0'::jsonb)::text WHERE key = '${BACKFILL_LEASE_KEY}'`);
  const summaries = async () => (await star()).map((r) => r.summary);
  const newSnapshot = (summary: string, minutes: number) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO jira_table_history (issuekey, summary, status, project, issuetype, priority, severity, service, synced_at)
       SELECT DISTINCT issuekey, '${summary}', 'BF Done', 'BFP1', 'BFTask', 'BFMedium', 'BFMinor', 'BFS1', now() + interval '${minutes} minutes' FROM jira_table_history WHERE issuekey LIKE 'BF-%'`
    );
  /**
   * Fail the nth lease RENEW statement. The in-transaction fencing check is the same statement and is counted too: the order per batch is
   * heartbeat, fencing check, so batch 1 is #1 and #2, batch 2 is #3 and #4. A retried statement is counted again.
   */
  function failHeartbeat(nths: number[], error: Error & { code?: string }) {
    const real = syncDb().$executeRaw.bind(syncDb());
    let n = 0;
    vi.spyOn(syncDb(), "$executeRaw").mockImplementation(((...a: unknown[]) => {
      if (String((a[0] as string[]).join(" ")).includes("update settings set value")) {
        n++;
        if (nths.includes(n)) return Promise.reject(error);
      }
      return (real as (...x: unknown[]) => unknown)(...a);
    }) as never);
  }
  /** Runs `hook` right before the FIRST write transaction passes to the database (the moment a stalled execution would be between "batch read" and "commit"). */
  function stallFirstTransaction(hook: () => Promise<void>, match: (opts?: { timeout?: number }) => boolean = () => true) {
    const real = syncDb().$transaction.bind(syncDb());
    let done = false;
    vi.spyOn(syncDb(), "$transaction").mockImplementation(((...args: unknown[]) => {
      if (done || !match(args[1] as { timeout?: number } | undefined)) return (real as (...a: unknown[]) => unknown)(...args);
      done = true;
      return (async () => {
        await hook();
        return (real as (...a: unknown[]) => unknown)(...args);
      })();
    }) as never);
  }

  it("1a. a lease that EXPIRES during a long batch but was not taken over is still ours: the commit renews it and goes through", async () => {
    await seed(10, 1);
    stallFirstTransaction(async () => {
      await expireLease();
    });
    const r = await runBackfillFromHistory(null, { issueBatchSize: 10 });
    expect(r.completed).toBe(true);
    expect(await countStar()).toBe(10);
    expect(await leaseRow()).toBeUndefined(); // and it was released normally
  });

  it("1b / 3. a lease that expires during a long batch AND is taken over: the old execution cannot commit that batch, so it cannot overwrite the new owner's newer data", async () => {
    await seed(10, 1);
    await runBackfillFromHistory(null); // the star rows exist, so the next runs take the UPDATE path
    await newSnapshot("MIDDLE", 1); // what the old execution reads
    let interleaved = false;
    stallFirstTransaction(async () => {
      // the old execution stalls here: batch read, commit not yet issued. Its lease expires and a NEW execution runs the whole table with newer data.
      await expireLease();
      await newSnapshot("NEWEST", 2);
      interleaved = true;
      await runBackfillFromHistory(null);
      expect(new Set(await summaries())).toEqual(new Set(["NEWEST"]));
    });
    const err = await runBackfillFromHistory(null, { issueBatchSize: 5 }).catch((e) => e);
    expect(interleaved).toBe(true);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(String(err.message)).toContain("lease was lost");
    expect(err.lastCursor).toBeNull(); // not one batch of the old execution committed
    expect(new Set(await summaries())).toEqual(new Set(["NEWEST"])); // the stale MIDDLE data did not overwrite the newer data
  });

  it("2a. heartbeat failure: the lease row is gone before a batch: the run stops, that batch writes nothing, earlier batches stay", async () => {
    await seed(20, 1);
    const err = await runBackfillFromHistory(null, {
      issueBatchSize: 5,
      onBatch: async (b) => {
        if (b.batch === 2) await prisma.$executeRawUnsafe(`DELETE FROM settings WHERE key = '${BACKFILL_LEASE_KEY}'`);
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(String(err.message)).toContain("lease was lost");
    expect(err.lastCursor).toBe(key(10));
    expect(await countStar()).toBe(10);
  });

  it("2b. heartbeat failure: a permanent database error on the heartbeat stops the run with a resumable error and no further writes", async () => {
    await seed(20, 1);
    failHeartbeat([3], Object.assign(new Error("permission denied for table settings"), { code: "P2010" })); // the heartbeat before batch 2
    const err = await runBackfillFromHistory(null, { issueBatchSize: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError);
    expect(err.lastCursor).toBe(key(5));
    expect(await countStar()).toBe(5);
    vi.restoreAllMocks();
    expect(await leaseRow()).toBeUndefined(); // released despite the failure
  });

  it("4. an old execution cannot release (or renew) the new owner's lease", async () => {
    await seed(10, 1);
    stallFirstTransaction(async () => {
      await setLease("the-new-owner", 60_000); // takeover while the old execution is stalled
    });
    const err = await runBackfillFromHistory(null, { issueBatchSize: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(BackfillBatchError); // fenced
    const v = await leaseRow();
    expect(v).toContain("the-new-owner"); // the old execution's release did not delete it...
    const expires = Number(JSON.parse(v!).expiresAt);
    expect(expires).toBeGreaterThan(Date.now() + 30_000); // ...and its renewals did not touch it (still the ttl the new owner set, not extended or shortened)
    expect(await countStar()).toBe(0);
  });

  it("the lease owner is a unique execution id (a full UUID, different for every run), and only the database clock decides expiry", async () => {
    await seed(20, 1);
    const owners: string[] = [];
    const realNow = Date.now();
    const skewed: unknown[] = [];
    await runBackfillFromHistory(null, {
      issueBatchSize: 10,
      onBatch: async () => {
        owners.push(JSON.parse((await leaseRow())!).owner);
        // the application clock jumps an hour ahead: a lease judged on it would look expired; judged on the database clock it is still held
        vi.spyOn(Date, "now").mockReturnValue(realNow + 3_600_000);
        skewed.push(await runBackfillFromHistory(null).catch((e) => e));
        vi.restoreAllMocks();
        vi.spyOn(console, "log").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
      },
    });
    for (const o of owners) expect(o).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(owners[0]).toBe(owners[1]); // one owner for the whole run
    for (const x of skewed) expect(x).toBeInstanceOf(BackfillAlreadyRunningError);
    await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'BF-%'`);
    let second = "";
    await runBackfillFromHistory(null, { onBatch: async () => { second = JSON.parse((await leaseRow())!).owner; } });
    expect(second).not.toBe(owners[0]); // a different execution, a different identity
  });

  it("5. concurrent lease acquisition: of eight simultaneous whole-table requests exactly one gets the lease", async () => {
    await seed(40, 1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let refused = 0;
    const attempt = () =>
      runBackfillFromHistory(null, { issueBatchSize: 10, onBatch: () => gate }).catch((e) => {
        if (e instanceof BackfillAlreadyRunningError && ++refused === 7) release(); // the winner is held in its first batch until the other seven have been refused
        return e;
      });
    const results = await Promise.all(Array.from({ length: 8 }, attempt));
    expect(refused).toBe(7);
    expect(results.filter((r) => !(r instanceof Error))).toHaveLength(1);
    expect(await countStar()).toBe(40);
  });

  it("6a. a transient database failure while renewing the lease is retried and the run completes", async () => {
    await seed(20, 1);
    failHeartbeat([1, 4], Object.assign(new Error("Server has closed the connection."), { code: "P1017" }));
    const r = await runBackfillFromHistory(null, { issueBatchSize: 5 });
    expect(r.completed).toBe(true);
    expect(await countStar()).toBe(20);
    expect((console.warn as unknown as { mock: { calls: string[][] } }).mock.calls.filter((c) => String(c[0]).includes('"what":"lease"')).length).toBe(2);
  });

  it("6b. a transient failure of the fencing check INSIDE the write transaction rolls the batch back and the batch is retried whole", async () => {
    await seed(10, 1);
    const real = syncDb().$transaction.bind(syncDb());
    let calls = 0;
    vi.spyOn(syncDb(), "$transaction").mockImplementation(((...args: unknown[]) => {
      calls++;
      if (calls === 1) return Promise.reject(Object.assign(new Error("Server has closed the connection."), { code: "P1017" }));
      return (real as (...a: unknown[]) => unknown)(...args);
    }) as never);
    const r = await runBackfillFromHistory(null, { issueBatchSize: 10 });
    expect(r.completed).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await countStar()).toBe(10);
  });

  it("transaction integrity: a takeover waits for an in-flight owner transaction (row lock on the lease) and is then refused, so there are never two valid writers", async () => {
    await seed(5, 1);
    await setLease("holder-a", 60_000);
    let bSettled = false;
    let b: Promise<unknown> | undefined;
    // holder-a is mid-transaction: it has renewed its lease (the fencing statement) and not yet committed. Expire it first, as a stalled holder's would be.
    await expireLease();
    await prisma.$transaction(async (tx) => {
      const n = await tx.$executeRaw`update settings set value = jsonb_build_object('owner', 'holder-a'::text, 'expiresAt', (extract(epoch from clock_timestamp()) * 1000)::bigint + 60000)::text where key = ${BACKFILL_LEASE_KEY} and value ~ '"owner": *"holder-a"'`;
      expect(n).toBe(1);
      b = runBackfillFromHistory(null).then(
        (v) => ((bSettled = true), v),
        (e) => ((bSettled = true), e)
      );
      await new Promise((r) => setTimeout(r, 500));
      expect(bSettled).toBe(false); // the takeover is blocked on the row lock for as long as holder-a's transaction is open
    });
    const outcome = await b;
    expect(outcome).toBeInstanceOf(BackfillAlreadyRunningError); // once holder-a committed, its lease was fresh: refused, not taken over
    expect(await leaseRow()).toContain("holder-a");
    expect(await countStar()).toBe(0);
  });

  it("the reset step is fenced too: a stale execution cannot archive orphans after losing its lease", async () => {
    await seed(6, 1);
    await prisma.jiraIssue.create({ data: { issueKey: "BF-ORPHAN", summary: "no snapshots" } });
    const restore = await snapshotArchiveState();
    try {
      stallFirstTransaction(async () => { await setLease("the-new-owner", 60_000); }, (o) => o?.timeout === 120_000);
      const err = await runBackfillFromHistory(null, { reset: true, issueBatchSize: 3 }).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(String(err.message)).toContain("lease was lost");
      expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "BF-ORPHAN" } }))!.deletedAt).toBeNull(); // nothing archived
      expect(await leaseRow()).toContain("the-new-owner");
    } finally {
      await restore();
    }
  });
});

describe("backfill: oversized issues", () => {
  const MIB = 1024 * 1024;
  /** make one issue's LATEST snapshot huge */
  const bloat = (n: number, bytes: number) =>
    prisma.$executeRawUnsafe(`UPDATE jira_table_history SET chart_time_in_status = repeat('q', ${bytes}) WHERE issuekey = '${key(n)}'`);

  it("an issue over the cap is never loaded, reported by name and size, its existing row is untouched, and the issues after it are processed", async () => {
    await seed(10, 1);
    await runBackfillFromHistory(null);
    const before = await prisma.jiraIssue.findUnique({ where: { issueKey: key(3) } });
    await prisma.$executeRawUnsafe(`INSERT INTO jira_table_history (issuekey, summary, status, project, issuetype, priority, severity, service, chart_time_in_status, synced_at)
      VALUES ('${key(3)}', 'CHANGED BUT HUGE', 'BF Done', 'BFP1', 'BFTask', 'BFMedium', 'BFMinor', 'BFS1', repeat('q', ${9 * MIB}), now() + interval '1 minute')`);
    await prisma.$executeRawUnsafe(`UPDATE jira_table_history SET summary = 'FRESH' WHERE issuekey IN ('${key(4)}', '${key(8)}') AND synced_at = (SELECT max(synced_at) FROM jira_table_history h2 WHERE h2.issuekey = jira_table_history.issuekey)`);
    const real = syncDb().jiraTableHistory.findMany.bind(syncDb().jiraTableHistory);
    const fetchedIds: number[] = [];
    vi.spyOn(syncDb().jiraTableHistory, "findMany").mockImplementation(((a: { where?: { id?: { in?: number[] } } }) => {
      fetchedIds.push(...(a?.where?.id?.in ?? []));
      return (real as (x: unknown) => unknown)(a);
    }) as never);
    const r = await runBackfillFromHistory(null);
    expect(r.completed).toBe(true);
    expect(r.issuesOversized).toBe(1);
    expect(r.oversized).toEqual([{ issueKey: key(3), bytes: expect.any(Number) }]);
    expect(r.oversized![0].bytes).toBeGreaterThan(9 * MIB);
    // never loaded: the huge snapshot's id was never requested
    const hugeId = (await prisma.$queryRawUnsafe<{ id: number }[]>(`SELECT id FROM jira_table_history WHERE issuekey = '${key(3)}' AND summary = 'CHANGED BUT HUGE'`))[0].id;
    expect(fetchedIds).not.toContain(hugeId);
    // not skipped silently AND not truncated: the row is exactly as it was
    const after = await prisma.jiraIssue.findUnique({ where: { issueKey: key(3) } });
    expect(after!.summary).toBe(before!.summary);
    expect(after!.deletedAt).toBeNull();
    // the others went through, including those AFTER the oversized one
    const rows = await star();
    expect(rows.find((x) => x.issue_key === key(4))!.summary).toBe("FRESH");
    expect(rows.find((x) => x.issue_key === key(8))!.summary).toBe("FRESH");
    // reported in the audit row
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).toMatchObject({ issuesOversized: 1, oversizedKeys: [key(3)], completed: true });
  });

  it("a 40 MB issue does not spike memory (it is never read), and cannot block the rest of the table", async () => {
    await seed(30, 1);
    await bloat(2, 40 * MIB);
    const heap0 = process.memoryUsage().heapUsed;
    let peak = heap0;
    const r = await runBackfillFromHistory(null, { issueBatchSize: 10, onBatch: () => { peak = Math.max(peak, process.memoryUsage().heapUsed); } });
    expect(r.issuesOversized).toBe(1);
    expect(await countStar()).toBe(29); // every other issue
    expect(peak - heap0).toBeLessThan(60 * MIB);
  }, 120_000);

  it("recovery: rerunning with a higher cap (what the CLI's --max-issue-mb does) processes the issue; the default run stays reporting it", async () => {
    await seed(5, 1);
    await bloat(2, 9 * MIB);
    const first = await runBackfillFromHistory(null);
    expect(first.issuesOversized).toBe(1);
    expect(await countStar()).toBe(4);
    const again = await runBackfillFromHistory(null);
    expect(again.issuesOversized).toBe(1); // still reported, every time: never silently dropped
    const recovered = await runBackfillFromHistory(null, { maxIssueBytes: 64 * MIB });
    expect(recovered.issuesOversized).toBeUndefined();
    expect(await countStar()).toBe(5);
  });

  it("the text already on the star-schema row counts too, so a small snapshot over a huge existing row is reported, not loaded", async () => {
    await seed(3, 1);
    await runBackfillFromHistory(null);
    await prisma.$executeRawUnsafe(`UPDATE jira_issues SET summary = repeat('s', ${9 * MIB}) WHERE issue_key = '${key(2)}'`);
    const r = await runBackfillFromHistory(null);
    expect(r.oversized?.map((o) => o.issueKey)).toEqual([key(2)]);
  });

  it("a scoped (post-sync) run reports an oversized issue as well", async () => {
    await seed(4, 1);
    await bloat(3, 9 * MIB);
    const r = await runBackfillFromHistory(null, { issueKeys: [key(1), key(3), key(4)] });
    expect(r.issuesProcessed).toBe(2);
    expect(r.oversized?.map((o) => o.issueKey)).toEqual([key(3)]);
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).toMatchObject({ issuesOversized: 1, oversizedKeys: [key(3)] });
  });

  it("with no oversized issue nothing about it appears in the result or the audit row", async () => {
    await seed(3, 1);
    const r = await runBackfillFromHistory(null);
    expect(r).not.toHaveProperty("issuesOversized");
    const [a] = await audits();
    expect(JSON.parse(a.details ?? "{}")).not.toHaveProperty("issuesOversized");
  });
});
