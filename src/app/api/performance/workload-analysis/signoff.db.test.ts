import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { User } from "@prisma/client";

/**
 * Sign-offs against a REAL PostgreSQL, with the real route handlers and store. Only the session and the
 * visibility context are replaced. It exists because the person lock (a Postgres advisory lock) and the
 * transaction are exactly what a mock cannot check: removing the lock makes the race test below fail.
 *
 * Not part of `npm test` (it needs a database): `npm run test:db`. It never truncates or edits anything it did
 * not create: every record it makes carries a per-run tag, and it deletes them afterwards. So it can also run
 * against a staging database, through the same pooled connection string the app uses there, to prove that
 * interactive transactions and pg_advisory_xact_lock behave through the pooler:
 *
 *   DATABASE_URL=<staging pooled url> DIRECT_URL=<same> POOLER_CHECK_ALLOW_HOST=<that url's host> npm run test:db
 *
 * It refuses any host that is not local or the CI service unless POOLER_CHECK_ALLOW_HOST names that exact host.
 */

const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
const allowed = ["localhost", "127.0.0.1", "postgres"].includes(host) || (process.env.POOLER_CHECK_ALLOW_HOST ?? "") === host;
if (!allowed) {
  throw new Error(
    `Refusing to run the database tests against host '${host}'. Only localhost, 127.0.0.1 or the CI service 'postgres' are accepted; ` +
      `for a staging database set POOLER_CHECK_ALLOW_HOST to exactly that host, and never use production.`
  );
}

let current: User;
let ctx: unknown;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => ctx }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getCurrentUser: async () => current }));
vi.mock("@/lib/settings", async (orig) => ({ ...(await orig<typeof import("@/lib/settings")>()), getSetting: async () => undefined }));

const { prisma } = await import("@/lib/db");
const { withPersonLock, saveProfile } = await import("@/lib/performance/workloadAnalysisStore");
const profileRoute = await import("./profile/route");
const ackRoute = await import("./ack/route");
const getRoute = await import("./route");

type Handler = (r: NextRequest) => Promise<Response>;
const send = (h: Handler, method: string, body: unknown) =>
  h(new NextRequest("http://localhost/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

/**
 * Run one request as `user`. The handler reads getCurrentUser() synchronously when it starts, so setting `current`
 * immediately before starting it gives each of two concurrent requests its own identity.
 */
const as = <T>(user: User, start: () => Promise<T>): Promise<T> => {
  current = user;
  return start();
};

// Everything this run creates carries this tag, in names and emails, so nothing it touches can be real data.
const RUN = randomBytes(4).toString("hex");
const nm = (base: string) => `${base} T${RUN}`;
const created = { users: [] as number[], jiraUsers: [] as number[] };
const makeUser = async (base: string, role: string, email = `${base.toLowerCase().replace(/\W+/g, ".")}.${RUN}@pooler-check.invalid`) => {
  const u = await prisma.user.create({ data: { name: nm(base), email, passwordHash: "x", role } });
  created.users.push(u.id);
  return u;
};

let admin: User, rizky: User, rizky2: User, manager: User, personId: number;
const ITER = Number(process.env.RACE_ITER ?? 40);
const YEAR = 2026;
const save = (profile: Record<string, unknown>, extra: Record<string, unknown> = {}) => send(profileRoute.PUT, "PUT", { person: personId, year: YEAR, profile, ...extra });
const tick = (role: string, formVersion?: string, acknowledged = true) => send(ackRoute.PUT, "PUT", { person: personId, year: YEAR, role, acknowledged, formVersion });
const row = () => prisma.workloadAnalysisProfile.findUnique({ where: { jiraUserId: personId } });
const yearAcks = async () => (((await row())?.acks ?? {}) as Record<string, Record<string, unknown>>)[String(YEAR)] ?? {};
const audits = async (action: string) =>
  (await prisma.auditLog.findMany({ where: { action, userId: { in: created.users } }, orderBy: { id: "asc" } })).map((a) => ({ userId: a.userId, createdAt: a.createdAt, ...JSON.parse(a.details ?? "{}") }));
async function versionFor(user: User) {
  const res = await as(user, () => getRoute.GET(new NextRequest(`http://localhost/x?year=${YEAR}&person=${personId}`)));
  return (await res.json()).formVersion as string;
}
/** Put a form into a known state: wipe this person's profile and name the approver, as `by`. */
async function resetForm() {
  await prisma.workloadAnalysisProfile.deleteMany({ where: { jiraUserId: personId } });
}

beforeAll(async () => {
  admin = await makeUser("Boss Admin", "admin");
  rizky = await makeUser("Rizky Darmawan", "manager");
  manager = await makeUser("Mona Manager", "manager");
  const person = await prisma.jiraUser.create({ data: { name: nm("Alice Subject"), email: `alice.${RUN}@pooler-check.invalid` } });
  created.jiraUsers.push(person.id);
  personId = person.id;
  ctx = { cfg: {}, jiraUsers: [{ id: personId, name: nm("Alice Subject"), jiraAccountId: null, role: null, level: null, tribe: null, squad: null }], roster: {}, visibleIds: null };
});
afterAll(async () => {
  // only what this run created: audit rows of its users, its person (cascades the form rows), then the users
  await prisma.auditLog.deleteMany({ where: { userId: { in: created.users } } });
  await prisma.jiraUser.deleteMany({ where: { id: { in: created.jiraUsers } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.$disconnect();
});

describe("transactions and the advisory lock (what a pooler could break)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("two sections for the same person never overlap; a different person is not held up", async () => {
    const log: Array<[string, string, number]> = [];
    const section = (name: string, id: number, ms: number) =>
      withPersonLock(id, async () => {
        log.push([name, "in", Date.now()]);
        await sleep(ms);
        log.push([name, "out", Date.now()]);
      });
    const other = personId + 1_000_000; // locks are keyed by number only; no such row is needed
    await Promise.all([section("A", personId, 350), sleep(60).then(() => section("B", personId, 10)), sleep(60).then(() => section("C", other, 10))]);
    const at = (name: string, what: string) => log.find((l) => l[0] === name && l[1] === what)![2];
    expect(at("B", "in")).toBeGreaterThanOrEqual(at("A", "out")); // B waited for A
    expect(at("C", "in")).toBeLessThan(at("A", "out")); // C did not
  });

  it("a failure rolls the whole transaction back and releases the lock", async () => {
    await resetForm();
    await expect(
      withPersonLock(personId, async (tx) => {
        await saveProfile(tx, personId, { ...(await import("@/lib/performance/workloadAnalysis")).emptyProfile(), remark: "must not persist" }, admin.id, { creator: null, verifier: null, approver: null });
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(await row()).toBeNull(); // nothing was committed
    const t = Date.now();
    await withPersonLock(personId, async () => undefined); // the lock was released with the rollback
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("sign-offs on a real database", () => {
  it("a manager assigns Rizky as approver (linked by id); only Rizky ticks; a stranger and a self-nominator cannot", async () => {
    await resetForm();
    expect((await as(manager, () => save({ approver: nm("Rizky Darmawan") }))).status).toBe(200);
    expect((await row())?.approverUserId).toBe(rizky.id);
    const version = await versionFor(rizky);
    expect((await as(manager, () => tick("approver", version))).status).toBe(403);
    expect((await as(manager, () => save({ approver: nm("Mona Manager") }))).status).toBe(403); // naming yourself
    expect((await row())?.approverUserId).toBe(rizky.id);
    expect((await as(rizky, () => tick("approver", version))).status).toBe(200);
    expect((await yearAcks()).approver).toMatchObject({ by: nm("Rizky Darmawan"), byUserId: rizky.id });
    expect(((await yearAcks()).approver as { contentVersion: string }).contentVersion).toMatch(/^[0-9a-f]{20}$/);
  });

  it("a stale version is refused (409) with nothing written, and the fresh one is accepted", async () => {
    await resetForm();
    await as(manager, () => save({ approver: nm("Rizky Darmawan") }));
    const opened = await versionFor(rizky);
    await as(manager, () => save({ approver: nm("Rizky Darmawan"), remark: "changed meanwhile" }));
    expect((await as(rizky, () => tick("approver", opened))).status).toBe(409);
    expect(await yearAcks()).toEqual({});
    const fresh = await versionFor(rizky);
    expect((await as(rizky, () => tick("approver", fresh))).status).toBe(200);
  });

  it("changing the content clears the tick; a refused save does not", async () => {
    expect((await as(manager, () => save({ approver: nm("Mona Manager"), remark: "x" }))).status).toBe(403);
    expect((await yearAcks()).approver).toBeDefined();
    const res = await as(manager, () => save({ approver: nm("Rizky Darmawan"), remark: "changed again" }));
    expect((await res.json()).acksCleared).toBe(true);
    expect(await yearAcks()).toEqual({});
  });

  it("the person the form is about cannot be its approver, except through an admin", async () => {
    await resetForm();
    const alice = await makeUser("Alice Subject", "manager", `alice.${RUN}@pooler-check.invalid`);
    const res = await as(manager, () => save({ approver: nm("Alice Subject") }));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toMatch(/person this form is about/);
    expect((await as(admin, () => save({ approver: nm("Alice Subject") }))).status).toBe(200);
    expect((await row())?.approverUserId).toBe(alice.id);
    await prisma.user.update({ where: { id: alice.id }, data: { isActive: false } }); // out of the way for the name-resolution tests
  });

  it("an employee may be Creator on their own form, and only there", async () => {
    await resetForm();
    const self = await makeUser("Alice Subject", "manager", `alice.${RUN}@pooler-check.invalid`.replace("alice.", "alice.self."));
    await prisma.jiraUser.update({ where: { id: personId }, data: { appUserId: self.id } });
    expect((await as(self, () => save({ creator: nm("Alice Subject") }))).status).toBe(200);
    expect((await row())?.creatorUserId).toBe(self.id);
    expect((await as(self, () => save({ creator: nm("Alice Subject"), approver: nm("Alice Subject") }))).status).toBe(403);
    await prisma.jiraUser.update({ where: { id: personId }, data: { appUserId: null } });
    await prisma.user.update({ where: { id: self.id }, data: { isActive: false } });
  });
});

describe("assignment policy on a real database", () => {
  it("a non-admin cannot replace or remove a signatory who has acknowledged; an admin can, and it is audited with both ids", async () => {
    await resetForm();
    const budi = await makeUser("Budi Santoso", "manager");
    await as(manager, () => save({ approver: nm("Rizky Darmawan") }));
    await as(rizky, async () => tick("approver", await versionFor(rizky)));
    for (const next of [nm("Budi Santoso"), ""]) {
      const res = await as(manager, () => save({ approver: next }));
      expect(res.status).toBe(403);
      expect((await res.json()).message).toMatch(/only an admin can replace or remove/);
    }
    expect((await row())?.approverUserId).toBe(rizky.id);
    expect((await yearAcks()).approver).toBeDefined();

    const before = new Date();
    const res = await as(admin, () => save({ approver: nm("Budi Santoso") }));
    expect(res.status).toBe(200);
    expect((await row())?.approverUserId).toBe(budi.id);
    expect(await yearAcks()).toEqual({}); // the acknowledgement of the previous signatory is gone
    const [change] = (await audits("workload_analysis.signatory_changed")).filter((a) => a.kind === "replaced");
    expect(change).toMatchObject({ userId: admin.id, jiraUserId: personId, role: "approver", previousUserId: rizky.id, nextUserId: budi.id });
    expect(change.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 2000); // when: the audit row's own timestamp
    expect(change.removedAcks.length + (await audits("workload_analysis.acknowledgements_cleared")).slice(-1)[0].removedAcks.length).toBeGreaterThan(0); // evidence kept
  });

  it("linking a previously unlinked box: the tick stays only if its actor id is the linked user and the content is unchanged", async () => {
    await resetForm();
    await as(manager, () => save({ approver: nm("Rizky Darmawan") }));
    await as(rizky, async () => tick("approver", await versionFor(rizky)));
    // matching: unlink as a legacy form would be, then an admin re-saves
    await prisma.workloadAnalysisProfile.update({ where: { jiraUserId: personId }, data: { approverUserId: null } });
    expect((await as(admin, () => save({ approver: nm("Rizky Darmawan") }))).status).toBe(200);
    expect((await row())?.approverUserId).toBe(rizky.id);
    expect((await yearAcks()).approver).toBeDefined();
    expect((await audits("workload_analysis.signatory_changed")).filter((a) => a.kind === "linked").slice(-1)[0].keptAcks[0].reason).toBe("matched");

    // an admin's tick on an unlinked box: the actor is not the signatory, so it must be given again
    await prisma.workloadAnalysisProfile.update({ where: { jiraUserId: personId }, data: { approverUserId: null, acks: { [YEAR]: { approver: { ...(await yearAcks()).approver as object, byUserId: admin.id } } } } });
    await as(admin, () => save({ approver: nm("Rizky Darmawan") }));
    expect(await yearAcks()).toEqual({});
    expect((await audits("workload_analysis.signatory_changed")).filter((a) => a.kind === "linked").slice(-1)[0].removedAcks[0].reason).toBe("actor_mismatch");

    // a legacy tick that recorded only a display name, even an exact and unique one
    await prisma.workloadAnalysisProfile.update({ where: { jiraUserId: personId }, data: { approverUserId: null, acks: { [YEAR]: { approver: { at: "2026-10-25T08:00:00.000Z", by: nm("Rizky Darmawan") } } } } });
    await as(admin, () => save({ approver: nm("Rizky Darmawan") }));
    expect(await yearAcks()).toEqual({});
    expect((await audits("workload_analysis.signatory_changed")).filter((a) => a.kind === "linked").slice(-1)[0].removedAcks[0].reason).toBe("actor_unknown");
  });

  it("two accounts with one name: the box stays unlinked and its tick is untouched", async () => {
    await resetForm();
    await as(manager, () => save({ approver: nm("Rizky Darmawan") }));
    await as(rizky, async () => tick("approver", await versionFor(rizky)));
    await prisma.workloadAnalysisProfile.update({ where: { jiraUserId: personId }, data: { approverUserId: null } });
    rizky2 = await makeUser("Rizky Darmawan", "manager", `rizky.dup.${RUN}@pooler-check.invalid`);
    await as(admin, () => save({ approver: nm("Rizky Darmawan") }));
    expect((await row())?.approverUserId).toBeNull();
    expect((await yearAcks()).approver).toBeDefined();
    await prisma.user.update({ where: { id: rizky.id }, data: { isActive: false } }); // exactly one active Rizky for the race test
  });
});

describe("the version returned by a save", () => {
  it("is exactly what the form's own load reports, so ticking straight after saving works (rows, hours, blanks and all)", async () => {
    await resetForm();
    await as(manager, () => save({ approver: "Someone Else" })); // a changed name, so a non-admin's save links it
    const res = await as(manager, () =>
      save(
        { approver: nm("Rizky Darmawan"), departemen: "  QA  " },
        { sections: { daily: [{ text: "  Standup ", hour: "0.5", remark: "" }, { text: "", hour: null, remark: "" }, { text: "Review", hour: 1, remark: "x" }] }, project: { "E-1": { hour: "8", remark: "" }, "E-2": { hour: null, remark: "" } } }
      )
    );
    expect(res.status).toBe(200);
    const saved = (await res.json()).formVersion as string;
    expect(await versionFor(manager)).toBe(saved);
    expect((await as(rizky2, () => tick("approver", saved))).status).toBe(200);
  });
});

describe("a save and a tick racing on the same form (real transactions and advisory lock)", () => {
  it(`never leaves a tick on changed content (${ITER} races, both orders)`, async () => {
    for (let i = 0; i < ITER; i++) {
      await as(admin, () => save({ approver: nm("Rizky Darmawan"), remark: `round ${i}` }));
      const opened = await versionFor(rizky2); // the signatory opens the form…
      const edit = () => as(admin, () => save({ approver: nm("Rizky Darmawan"), remark: `edited ${i}` }));
      const sign = () => as(rizky2, () => tick("approver", opened)); // …an admin edits it as the signatory ticks
      const [a, b] = i % 2 === 0 ? await Promise.all([edit(), sign()]) : (await Promise.all([sign(), edit()])).reverse();
      expect(a.status).toBe(200);
      expect([200, 409]).toContain(b.status);
      expect((await row())?.remark).toBe(`edited ${i}`);
      expect((await yearAcks()).approver, `round ${i}: a tick survived the edit (tick answered ${b.status})`).toBeUndefined();
    }
  }, 120_000);
});
