import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// The majority guard looks only at FIRST sightings. Re-confirming issues already recorded as missing must still pass every independent
// check (fresh 404, Browse permission, minimum interval). Real migrated PostgreSQL, Jira faked. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the re-confirmation database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
}));

const { prisma } = await import("@/lib/db");
const { runDeletionReconcile, runDeletionReconcileTick, MODE_KEY, DRY_RUN_STATE_KEY, LEASE_KEY, LAST_RUN_KEY, ALERT_KEY, AUTO_CONFIRM_KEY, FOCUS_KEY } = await import("./deletionReconcile");
const { applyVerdicts, acquireLease } = await import("./deletionStore");
type Probe = import("./jiraExistence").JiraProbe;

type St = "exists" | "missing" | "error";
const world = new Map<string, St>();
let browse: boolean | null = true;
const fakeProbe = (): Probe => ({
  async search(keys) {
    return { kind: "ok", found: new Set(keys.filter((k) => (world.get(k) ?? "exists") === "exists")) };
  },
  async getIssue(key) {
    const st = world.get(key) ?? "exists";
    if (st === "exists") return { kind: "exists", actualKey: key };
    if (st === "error") return { kind: "error", reason: "HTTP 503" };
    return { kind: "not_found" };
  },
  async canBrowse() {
    return browse;
  },
});

const H = 3_600_000;
const T0 = new Date("2026-11-10T00:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * H);
const run = (now: Date, over: Record<string, unknown> = {}) =>
  runDeletionReconcile(null, {
    delayMs: 0, sleep: async () => {}, now, probe: fakeProbe(), allTypes: true, projects: ["RCA"], autoConfirm: true,
    confirmAfterHours: 1, recheckMissingAfterHours: 1, maxNewMissingPerRun: 1000, maxNewDeleted: 1000, ...over,
  });

async function seed(n: number) {
  const t = await prisma.jiraIssueType.upsert({ where: { name: "Task" }, update: {}, create: { name: "Task" } });
  await prisma.jiraIssue.create({ data: { issueKey: `RCA-${n}`, summary: `Issue ${n}`, createdDate: new Date("2026-03-01T00:00:00Z"), issueTypeId: t.id } });
}
const seedMany = async (from: number, to: number) => { for (let i = from; i <= to; i++) await seed(i); };
const flag = async (n: number) => {
  const r = (await prisma.jiraIssue.findUnique({ where: { issueKey: `RCA-${n}` } }))!;
  return { deleted: r.jiraDeletedAt !== null, missingSince: r.jiraMissingSince !== null };
};
const count = async (where: "deleted" | "missing") =>
  Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from jira_issues where issue_key like 'RCA-%' and ${where === "deleted" ? "jira_deleted_at is not null" : "jira_missing_since is not null and jira_deleted_at is null"}`))[0].n);

async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_id like 'RCA-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'RCA-%'`);
  await prisma.$executeRawUnsafe(`delete from settings where key in ('${MODE_KEY}', '${DRY_RUN_STATE_KEY}', '${LEASE_KEY}', '${LAST_RUN_KEY}', '${ALERT_KEY}', '${AUTO_CONFIRM_KEY}', '${FOCUS_KEY}')`);
}
beforeEach(async () => {
  await clean();
  world.clear();
  browse = true;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

/** 30 issues, all gone from Jira, each recorded as missing once (in small batches, so the guard never sees a majority of new ones). */
async function thirtyRecordedMissing() {
  await seedMany(1, 30);
  for (let i = 1; i <= 30; i++) world.set(`RCA-${i}`, "missing");
  const first = await run(T0, { batchSize: 5 });
  expect(first).toMatchObject({ checked: 30, suspiciousBatches: 0, confirmedDeleted: [] });
  expect(await count("missing")).toBe(30);
}

describe("all-missing re-confirmation batches", () => {
  it("a queue of nothing but already-recorded missing issues is confirmed, not held back as suspicious", async () => {
    await thirtyRecordedMissing();
    const s = await run(at(2), { batchSize: 100 });
    expect(s.suspiciousBatches).toBe(0);
    expect(s.confirmedDeleted).toHaveLength(30);
    expect(await count("deleted")).toBe(30);
  });

  it("still waits for the minimum interval: one hour must have passed since the first sighting", async () => {
    await thirtyRecordedMissing();
    const s = await run(at(0.5), { batchSize: 100, confirmAfterHours: 1, recheckMissingAfterHours: 0 });
    expect(s.confirmedDeleted).toEqual([]);
    expect(await count("deleted")).toBe(0);
    expect(await count("missing")).toBe(30);
  });

  it("still needs proof of Browse permission: without it nothing is flagged and the first sighting is kept", async () => {
    await thirtyRecordedMissing();
    browse = false;
    const s = await run(at(2), { batchSize: 100 });
    expect(s.confirmedDeleted).toEqual([]);
    expect(s.unverifiable).toBe(30);
    expect(s.unverifiableSample[0].reason).toMatch(/Browse permission/);
    expect(await count("deleted")).toBe(0);
    expect(await count("missing")).toBe(30);
    browse = null; // permission could not be checked at all
    expect((await run(at(3), { batchSize: 100 })).confirmedDeleted).toEqual([]);
    expect(await count("deleted")).toBe(0);
  });

  it("still needs a fresh 404 per issue: an unverifiable answer flags nothing", async () => {
    await thirtyRecordedMissing();
    for (let i = 1; i <= 30; i++) world.set(`RCA-${i}`, "error");
    const s = await run(at(2), { batchSize: 100 });
    expect(s.confirmedDeleted).toEqual([]);
    expect(s.unverifiable).toBe(30);
    expect(await count("deleted")).toBe(0);
    expect(await count("missing")).toBe(30);
  });
});

describe("mixed batches", () => {
  it("only the issues that answer 404 are flagged; those that exist again are restored (cleared), the rest stay as they were", async () => {
    await thirtyRecordedMissing();
    for (let i = 1; i <= 5; i++) world.set(`RCA-${i}`, "exists"); // came back
    for (let i = 6; i <= 8; i++) world.set(`RCA-${i}`, "error"); // cannot be verified now
    const s = await run(at(2), { batchSize: 100 });
    expect(s.suspiciousBatches).toBe(0);
    expect(s.confirmedDeleted).toHaveLength(22);
    expect(s.unverifiable).toBe(3);
    for (let i = 1; i <= 5; i++) expect(await flag(i)).toEqual({ deleted: false, missingSince: false }); // restored
    for (let i = 6; i <= 8; i++) expect(await flag(i)).toEqual({ deleted: false, missingSince: true }); // untouched
    for (let i = 9; i <= 30; i++) expect(await flag(i)).toEqual({ deleted: true, missingSince: true });
  });

  it("re-confirmations mixed with a few first sightings: the first sightings are recorded, the re-confirmations flagged", async () => {
    await thirtyRecordedMissing();
    await seedMany(31, 35);
    for (let i = 31; i <= 35; i++) world.set(`RCA-${i}`, "missing");
    const s = await run(at(2), { batchSize: 100 });
    expect(s.suspiciousBatches).toBe(0);
    expect(s.confirmedDeleted).toHaveLength(30);
    expect(s.firstSighting).toHaveLength(5);
    for (let i = 31; i <= 35; i++) expect(await flag(i)).toEqual({ deleted: false, missingSince: true });
  });
});

describe("first sightings keep the full guard", () => {
  it("a batch where most issues are newly missing at once is held back whole, re-confirmations in it included", async () => {
    await seedMany(1, 5);
    for (let i = 1; i <= 5; i++) world.set(`RCA-${i}`, "missing");
    await run(T0, { batchSize: 5 }); // 5 recorded once
    await seedMany(6, 45); // 40 brand-new
    for (let i = 6; i <= 45; i++) world.set(`RCA-${i}`, "missing");
    const s = await run(at(2), { batchSize: 100 });
    expect(s.suspiciousBatches).toBe(1);
    expect(s.confirmedDeleted).toEqual([]);
    expect(s.firstSighting).toEqual([]);
    expect(await count("deleted")).toBe(0);
    expect(await count("missing")).toBe(5);
  });

  it("the per-run anomaly breaker still counts first sightings only", async () => {
    await seedMany(1, 20);
    for (let i = 1; i <= 20; i++) world.set(`RCA-${i}`, i <= 12 ? "missing" : "exists");
    const s = await run(T0, { batchSize: 20, maxNewMissingPerRun: 5 }); // 12 of 20 is also a majority; either way nothing is recorded
    expect(await count("missing")).toBe(0);
    expect(s.confirmedDeleted).toEqual([]);
  });

  it("a dry run writes nothing but reports the same candidates", async () => {
    await thirtyRecordedMissing();
    const s = await run(at(2), { batchSize: 100, dryRun: true });
    expect(s.confirmedDeleted).toHaveLength(30);
    expect(await count("deleted")).toBe(0);
  });
});

describe("restored issues", () => {
  it("an issue that is back in Jira is cleared and never flagged, whatever its earlier sighting", async () => {
    await seed(1);
    world.set("RCA-1", "missing");
    await run(T0);
    expect((await flag(1)).missingSince).toBe(true);
    world.set("RCA-1", "exists");
    const s = await run(at(2));
    expect(s.confirmedDeleted).toEqual([]);
    expect(await flag(1)).toEqual({ deleted: false, missingSince: false });
  });
});

describe("concurrent runs", () => {
  it("a second tick while one holds the lease does nothing and touches no Jira", async () => {
    await seedMany(1, 3);
    await prisma.$executeRaw`insert into settings (key, value, updated_at) values (${MODE_KEY}, '"on"', now()) on conflict (key) do update set value = excluded.value`;
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true);
    const search = vi.fn();
    const out = await runDeletionReconcileTick({ now: T0, probe: { ...fakeProbe(), search }, delayMs: 0 });
    expect(out).toEqual({ ran: false, reason: "another reconcile run is in progress" });
    expect(search).not.toHaveBeenCalled();
  });

  it("two confirmations applied at the same moment flag each issue once and leave consistent data", async () => {
    await thirtyRecordedMissing();
    const keys = Array.from({ length: 30 }, (_, i) => `RCA-${i + 1}`);
    const o = { now: at(2), confirmAfterMs: H, maxNewDeleted: 1000, alreadyConfirmedThisRun: 0, dryRun: false, autoConfirm: true };
    await Promise.all([applyVerdicts([], keys, o), applyVerdicts([], keys, o)]);
    expect(await count("deleted")).toBe(30);
    const rows = await prisma.jiraIssue.findMany({ where: { issueKey: { startsWith: "RCA-" } } });
    expect(new Set(rows.map((r) => r.jiraDeletedAt?.toISOString())).size).toBe(1); // one timestamp: the first write won, the second did not overwrite
  });
});
