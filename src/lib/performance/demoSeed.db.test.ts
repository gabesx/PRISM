import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

// Regression coverage for the 2026-11-17 demo-seed incident: prisma/seed.ts sample snapshots (AL-1001..1003) outlived the sample data, collided with
// real Jira issues, and a whole-table Backfill rebuilt a jira_issues row from one of them. Real, migrated PostgreSQL; throwaway database only.
// Everything seeded here is keyed DS-… and removed afterwards.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the demo-seed database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { runBackfillFromHistory } = await import("@/lib/backfill");
const { findDemoSeedRows } = await import("./demoSeedGuard");

const ID_BASE = 9_000_000_000; // Jira ids for the fake "real" identities

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM jira_issue_field_events WHERE jira_issue_id >= ${ID_BASE}`);
  await prisma.$executeRawUnsafe(`DELETE FROM jira_issue_identity WHERE jira_issue_id >= ${ID_BASE}`);
  await prisma.$executeRawUnsafe(`DELETE FROM jira_table_history WHERE issuekey LIKE 'DS-%'`);
  await prisma.$executeRawUnsafe(`DELETE FROM jira_issues WHERE issue_key LIKE 'DS-%'`);
  await prisma.$executeRawUnsafe(`DELETE FROM settings WHERE key = 'performance.backfill_lease'`);
}
beforeEach(async () => {
  await wipe();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

/** A snapshot row. `demo` makes it look like the prisma/seed.ts sample data. */
async function snapshot(issuekey: string, o: { demo?: boolean; summary?: string } = {}) {
  await prisma.jiraTableHistory.create({
    data: {
      issuekey,
      summary: o.summary ?? `Summary of ${issuekey}`,
      createdDate: new Date("2026-07-01T00:00:00Z"),
      updatedDate: new Date("2026-07-05T00:00:00Z"),
      issuetype: "DSTask",
      status: "DSDone",
      priority: "DSMedium",
      project: o.demo ? "Allofresh Core" : "DSProject",
      assignee: JSON.stringify({ accountId: o.demo ? "acc-002" : "5b1f0c0de1", displayName: o.demo ? "Budi Santoso" : "Real Person" }),
    },
  });
}
const issueRow = async (key: string) => (await prisma.$queryRaw<{ id: number; fp: string }[]>`SELECT id, md5(t::text) AS fp FROM jira_issues t WHERE issue_key = ${key}`)[0];
const issueCount = async (key: string) => Number((await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM jira_issues WHERE issue_key = ${key}`)[0].n);
const fullBackfill = () => runBackfillFromHistory(null, {});

describe("full Backfill and deleted snapshots", () => {
  it("CONTROL (the incident): a leftover snapshot with no live row DOES make the full Backfill rebuild the issue", async () => {
    await snapshot("DS-1", { demo: true });
    expect(await issueCount("DS-1")).toBe(0);
    await fullBackfill();
    expect(await issueCount("DS-1")).toBe(1);
  });

  it("once the only snapshot is deleted, a full Backfill cannot recreate the issue", async () => {
    await snapshot("DS-1", { demo: true });
    await fullBackfill();
    expect(await issueCount("DS-1")).toBe(1);
    // the approved cleanup: both the snapshot and the issue row, matched by key AND immutable id
    const { id } = (await issueRow("DS-1"))!;
    await prisma.$executeRaw`DELETE FROM jira_table_history WHERE issuekey = 'DS-1'`;
    await prisma.$executeRaw`DELETE FROM jira_issues WHERE id = ${id} AND issue_key = 'DS-1'`;
    await fullBackfill();
    await fullBackfill(); // and again: idempotent
    expect(await issueCount("DS-1")).toBe(0);
    expect(await prisma.jiraTableHistory.count({ where: { issuekey: "DS-1" } })).toBe(0);
  });
});

describe("legitimate history survives the cleanup and later Backfills", () => {
  it("identity, status events and the legitimate issue row are unchanged", async () => {
    await snapshot("DS-1", { demo: true });
    await snapshot("DS-2");
    await fullBackfill();
    const keep = (await issueRow("DS-2"))!;
    await prisma.$executeRawUnsafe(`INSERT INTO jira_issue_identity (jira_issue_id, issue_key, project_key) VALUES (${ID_BASE + 1}, 'DS-1', 'DS'), (${ID_BASE + 2}, 'DS-2', 'DS')`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, event_at, from_value, to_value, source, captured_at)
       VALUES (${ID_BASE + 1}, 1, 0, 'status', now(), 'To Do', 'In Progress', 'changelog_endpoint', now()), (${ID_BASE + 2}, 1, 0, 'status', now(), 'To Do', 'Done', 'changelog_endpoint', now())`
    );
    const countsBefore = await prisma.$queryRawUnsafe<{ i: bigint; e: bigint }[]>(`SELECT (SELECT count(*) FROM jira_issue_identity WHERE jira_issue_id >= ${ID_BASE}) i, (SELECT count(*) FROM jira_issue_field_events WHERE jira_issue_id >= ${ID_BASE}) e`);

    const { id } = (await issueRow("DS-1"))!;
    await prisma.$executeRaw`DELETE FROM jira_table_history WHERE issuekey = 'DS-1'`;
    await prisma.$executeRaw`DELETE FROM jira_issues WHERE id = ${id} AND issue_key = 'DS-1'`;
    await fullBackfill();

    expect(await issueRow("DS-2")).toEqual(keep); // byte-identical row: not touched
    const countsAfter = await prisma.$queryRawUnsafe<{ i: bigint; e: bigint }[]>(`SELECT (SELECT count(*) FROM jira_issue_identity WHERE jira_issue_id >= ${ID_BASE}) i, (SELECT count(*) FROM jira_issue_field_events WHERE jira_issue_id >= ${ID_BASE}) e`);
    expect(countsAfter).toEqual(countsBefore); // identity and real history events are not part of the cleanup
    expect(await issueCount("DS-1")).toBe(0);
  });
});

describe("demo-seed detection (read-only, runs before a Backfill)", () => {
  it("flags demo project names and demo account ids in snapshots, and nothing else", async () => {
    await snapshot("DS-1", { demo: true });
    await snapshot("DS-2");
    const found = await findDemoSeedRows({ keyLike: "DS-%" });
    expect(found.map((f) => [f.issueKey, f.source])).toEqual([["DS-1", "snapshot"]]);
    expect(found[0].reasons.join(" ")).toMatch(/demo project name: Allofresh Core/);
    expect(found[0].reasons.join(" ")).toMatch(/demo account id/);
  });

  it("flags a demo key that collides with a real Jira identity (the AL-1002 case) and reports the real Jira id", async () => {
    await snapshot("DS-1", { demo: true });
    await prisma.$executeRawUnsafe(`INSERT INTO jira_issue_identity (jira_issue_id, issue_key, project_key) VALUES (${ID_BASE + 7}, 'DS-1', 'DS')`);
    const [f] = await findDemoSeedRows({ keyLike: "DS-%" });
    expect(f).toMatchObject({ issueKey: "DS-1", collidesWithRealIdentity: true, jiraIssueId: String(ID_BASE + 7) });
  });

  it("also flags a demo-derived jira_issues row, and goes quiet after the approved cleanup", async () => {
    await snapshot("DS-1", { demo: true });
    await fullBackfill();
    const before = await findDemoSeedRows({ keyLike: "DS-%" });
    expect(before.map((f) => f.source).sort()).toEqual(["issue", "snapshot"]);
    await prisma.$executeRaw`DELETE FROM jira_table_history WHERE issuekey = 'DS-1'`;
    await prisma.$executeRaw`DELETE FROM jira_issues WHERE issue_key = 'DS-1'`;
    expect(await findDemoSeedRows({ keyLike: "DS-%" })).toEqual([]);
  });

  it("does not flag real-looking data (opaque Jira account ids, ordinary project names)", async () => {
    await snapshot("DS-1");
    await snapshot("DS-2");
    await fullBackfill();
    expect(await findDemoSeedRows({ keyLike: "DS-%" })).toEqual([]);
  });
});

describe("the seed script cannot put sample data into a populated database", () => {
  it("prisma/seed.ts adds no sample snapshots, people or squads once real issues exist", async () => {
    await snapshot("DS-9"); // a real-looking (non AL-100x) issue key in the snapshot table
    await fullBackfill(); // -> a jira_issues row whose key is not AL-100x: "real Jira data present"
    expect(await issueCount("DS-9")).toBe(1);
    const state = async () => ({
      history: await prisma.jiraTableHistory.count(),
      sampleHistory: await prisma.jiraTableHistory.count({ where: { issuekey: { in: ["AL-1001", "AL-1002", "AL-1003"] }, project: { in: ["Allofresh Core", "Allofresh Logistics"] } } }),
      demoPeople: await prisma.jiraUser.count({ where: { jiraAccountId: { startsWith: "acc-00" } } }),
      roster: await prisma.squadRosterMember.count({ where: { jiraAccountId: { startsWith: "acc-00" } } }),
    });
    const before = await state();
    const seedUsersBefore = await prisma.user.count({ where: { email: { in: ["admin@example.id", "supervisor@example.id", "manager@example.id"] } } });

    execFileSync("npx", ["tsx", "prisma/seed.ts"], { cwd: join(__dirname, "../../.."), env: process.env, stdio: "pipe", timeout: 90_000 });

    expect(await state()).toEqual(before); // sample dataset skipped
    // the script's only write in this mode is the three app accounts; remove them if this run created them
    if (seedUsersBefore === 0) await prisma.user.deleteMany({ where: { email: { in: ["admin@example.id", "supervisor@example.id", "manager@example.id"] } } });
  }, 120_000);
});
