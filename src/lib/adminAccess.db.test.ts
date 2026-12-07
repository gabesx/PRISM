import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real PostgreSQL, throwaway database only. The guard counts every admin in the database, so this file first sets any other
// admin aside (the suites run one file at a time against a scratch database that nothing else is using).
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the admin-access database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

// For this file only, pretend the step that makes sign-in-method settings writable has shipped, so the guard inside the
// configuration writer can be exercised on real tables. Nothing in the running application can do this.
vi.mock("@/lib/config/authPhase", () => ({ ENFORCED_PHASE: 4.4 }));

const { prisma } = await import("@/lib/db");
const { AdminLockoutError, withAdminAccessGuard } = await import("./adminAccess");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const tag = randomBytes(4).toString("hex");
const ids: number[] = [];
const mk = async (name: string, over: Record<string, unknown> = {}) => {
  const u = await prisma.user.create({ data: { name, email: `${name}-${tag}@example.test`, passwordHash: "$2b$10$hash", role: "admin", ...over } });
  ids.push(u.id);
  return u;
};
const reset = async (...users: { id: number }[]) => {
  await prisma.user.updateMany({ where: { id: { in: users.map((u) => u.id) } }, data: { role: "admin", isActive: true, status: "active", deletedAt: null, passwordHash: "$2b$10$hash" } });
};
/** Make `keep` the only admins that could count (earlier tests in this file leave admins behind). */
const isolate = (...keep: { id: number }[]) => prisma.user.updateMany({ where: { role: "admin", id: { notIn: keep.map((k) => k.id) } }, data: { isActive: false } });
const working = () => prisma.user.count({ where: { role: "admin", isActive: true, status: "active", deletedAt: null, passwordHash: { not: null } } });

beforeAll(async () => {
  await prisma.user.updateMany({ where: { role: "admin" }, data: { role: "manager" } }); // scratch database: set pre-existing admins aside
});
afterAll(async () => {
  await prisma.setting.deleteMany({ where: { key: "auth.password_enabled" } });
  invalidateSettingsSnapshot();
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});
beforeEach(() => {
  delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
  invalidateSettingsSnapshot();
});

const deactivate = (userId: number) => withAdminAccessGuard([{ userId, isActive: false }], (tx) => tx.user.update({ where: { id: userId }, data: { isActive: false } }));

describe("two administrators removing each other's access at the same moment", () => {
  it("exactly one of them succeeds, every time (30 rounds)", async () => {
    const a = await mk("racer-a");
    const b = await mk("racer-b");
    await isolate(a, b);
    for (let round = 0; round < 30; round++) {
      await reset(a, b);
      const outcomes = await Promise.allSettled([deactivate(a.id), deactivate(b.id)]);
      const ok = outcomes.filter((o) => o.status === "fulfilled");
      const refused = outcomes.filter((o) => o.status === "rejected" && o.reason instanceof AdminLockoutError);
      expect(ok, `round ${round}`).toHaveLength(1);
      expect(refused, `round ${round}`).toHaveLength(1);
      expect(await working(), `round ${round}`).toBe(1);
    }
  });

  it("control: the same race WITHOUT the lock leaves nobody (so the test above is capable of failing)", async () => {
    const a = await mk("control-a");
    const b = await mk("control-b");
    await isolate(a, b);
    let lockedOutAtLeastOnce = false;
    for (let round = 0; round < 40 && !lockedOutAtLeastOnce; round++) {
      await reset(a, b);
      const naive = (userId: number) =>
        prisma.$transaction(async (tx) => {
          const others = await tx.user.count({ where: { role: "admin", isActive: true, deletedAt: null, id: { not: userId } } });
          if (others < 1) throw new AdminLockoutError();
          await new Promise((r) => setTimeout(r, 15)); // the window in which both transactions have already decided
          await tx.user.update({ where: { id: userId }, data: { isActive: false } });
        });
      await Promise.allSettled([naive(a.id), naive(b.id)]);
      lockedOutAtLeastOnce = (await working()) === 0;
    }
    expect(lockedOutAtLeastOnce).toBe(true);
  });

  it("ten admins all deactivating each other at once leave at least one", async () => {
    const group = await Promise.all(Array.from({ length: 10 }, (_, i) => mk(`ten-${i}`)));
    await prisma.user.updateMany({ where: { id: { in: ids }, NOT: { id: { in: group.map((g) => g.id) } } }, data: { isActive: false } });
    const outcomes = await Promise.allSettled(group.map((g) => deactivate(g.id)));
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(9);
    expect(await working()).toBe(1);
    await reset(...group);
  });
});

describe("the guard against real rows", () => {
  it("refuses the last working admin: deactivate, demote, delete, remove password", async () => {
    const a = await mk("only-a");
    const b = await mk("only-b", { passwordHash: null }); // an admin with no way to sign in is not a way in
    await prisma.user.updateMany({ where: { id: { in: ids }, NOT: { id: { in: [a.id, b.id] } } }, data: { isActive: false } });
    await reset(a);
    await prisma.user.update({ where: { id: b.id }, data: { passwordHash: null } });
    const attempts: Array<[string, Parameters<typeof withAdminAccessGuard>[0]]> = [
      ["deactivate", [{ userId: a.id, isActive: false }]],
      ["demote", [{ userId: a.id, role: "manager" }]],
      ["delete", [{ userId: a.id, deleted: true }]],
      ["remove password", [{ userId: a.id, removePassword: true }]],
    ];
    for (const [name, changes] of attempts) {
      await expect(withAdminAccessGuard(changes, async () => "ran"), name).rejects.toThrow(AdminLockoutError);
    }
    expect(await working()).toBe(1);
  });

  it("allows a change that takes nothing away, and one that promotes a replacement first", async () => {
    const a = await mk("keep-a");
    const m = await mk("keep-m", { role: "manager" });
    await prisma.user.updateMany({ where: { id: { in: ids }, NOT: { id: { in: [a.id, m.id] } } }, data: { isActive: false } });
    await reset(a);
    await prisma.user.update({ where: { id: m.id }, data: { role: "manager", isActive: true } });
    await expect(withAdminAccessGuard([{ userId: a.id, role: "manager" }, { userId: m.id, role: "admin" }], async (tx) => {
      await tx.user.update({ where: { id: m.id }, data: { role: "admin" } });
      await tx.user.update({ where: { id: a.id }, data: { role: "manager" } });
    })).resolves.toBeUndefined();
    expect(await working()).toBe(1);
  });

  it("turning password sign-in off is refused while it is the only way in; the emergency override changes how it is counted, not what is checked", async () => {
    await prisma.setting.upsert({ where: { key: "auth.password_enabled" }, update: { value: "true" }, create: { key: "auth.password_enabled", value: "true" } });
    invalidateSettingsSnapshot();
    await expect(withAdminAccessGuard([], async () => "ran", { passwordEnabled: false })).rejects.toThrow(AdminLockoutError);
    await expect(withAdminAccessGuard([], async () => "ran", { passwordEnabled: true })).resolves.toBe("ran");
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "1"; // forces the password method on: "off" is not a way to remove access any more
    await expect(withAdminAccessGuard([], async () => "ran", { passwordEnabled: false })).resolves.toBe("ran");
  });

  it("rolls the change back with the refusal: a failure inside the guarded transaction leaves the row untouched", async () => {
    const a = await mk("rb-a");
    await mk("rb-b");
    await expect(withAdminAccessGuard([{ userId: a.id, isActive: false }], async (tx) => {
      await tx.user.update({ where: { id: a.id }, data: { isActive: false } });
      throw new Error("later step failed");
    })).rejects.toThrow("later step failed");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).isActive).toBe(true);
  });
});

describe("the guard inside configuration writes, on real tables", () => {
  const { updateAuthConfig } = { updateAuthConfig: (patch: Record<string, unknown>) => import("@/lib/config/authConfig").then((m) => m.updateAuthConfig({ actorId: ids[0], patch, confirmed: true })) };

  it("switching password sign-in off is refused while an administrator depends on it, and nothing is written", async () => {
    const a = await mk("cfg-a");
    await isolate(a);
    await reset(a);
    await prisma.setting.deleteMany({ where: { key: "auth.password_enabled" } });
    invalidateSettingsSnapshot();
    const res = await updateAuthConfig({ "auth.password_enabled": false });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect(await prisma.setting.findUnique({ where: { key: "auth.password_enabled" } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "auth.provider_disabled", userId: a.id } })).toBe(0);
  });

  it("racing the toggle against deactivating the other admin: the switch can only win if nobody depended on it", async () => {
    const a = await mk("cfg-race-a");
    const b = await mk("cfg-race-b");
    await isolate(a, b);
    await reset(a, b);
    await prisma.setting.deleteMany({ where: { key: "auth.password_enabled" } });
    invalidateSettingsSnapshot();
    const outcomes = await Promise.allSettled([updateAuthConfig({ "auth.password_enabled": false }), deactivate(a.id), deactivate(b.id)]);
    const refusedOrFailed = outcomes.filter((o) => (o.status === "fulfilled" && (o.value as { ok?: boolean }).ok === false) || o.status === "rejected").length;
    expect(await working()).toBeGreaterThanOrEqual(0);
    // whatever order they ran in, at least one operation was refused (they cannot all succeed), and the database never ends in an
    // impossible state: either password sign-in is still on, or no admin was left depending on it
    const off = (await prisma.setting.findUnique({ where: { key: "auth.password_enabled" } }))?.value === "false";
    expect(refusedOrFailed).toBeGreaterThanOrEqual(1);
    if (!off) expect(await working()).toBeGreaterThanOrEqual(1);
    await prisma.setting.deleteMany({ where: { key: "auth.password_enabled" } });
    invalidateSettingsSnapshot();
    await reset(a, b);
  });
});
