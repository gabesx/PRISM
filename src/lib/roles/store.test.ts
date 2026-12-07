import { beforeEach, describe, expect, it, vi } from "vitest";

// The store against an in-memory fake of the few Prisma calls it uses: caching, fail-closed resolution, and every audited write.
const db = vi.hoisted(() => ({
  roles: new Map<string, { key: string; label: string; baseRole: string; builtin: boolean; createdAt: Date; updatedAt: Date }>(),
  pages: new Map<string, boolean>(),
  users: [] as { role: string }[],
  audits: [] as Array<{ userId: number; action: string; resourceId: string; beforeState: string | null; afterState: string | null }>,
  reads: 0,
}));
vi.mock("@/lib/db", () => {
  const pagesOf = (key: string) => [...db.pages].filter(([k]) => k.startsWith(`${key}|`)).map(([k, allowed]) => ({ pageId: k.split("|")[1], allowed }));
  const prisma: Record<string, unknown> = {
    role: {
      findMany: async () => { db.reads++; return [...db.roles.values()].map((r) => ({ ...r, pages: pagesOf(r.key) })); },
      create: async ({ data }: { data: { key: string; label: string; baseRole: string; builtin: boolean } }) => { const r = { ...data, createdAt: new Date(), updatedAt: new Date() }; db.roles.set(data.key, r); return r; },
      update: async ({ where, data }: { where: { key: string }; data: { label: string; baseRole: string } }) => { const r = db.roles.get(where.key)!; Object.assign(r, data); return r; },
      delete: async ({ where }: { where: { key: string } }) => { db.roles.delete(where.key); for (const k of [...db.pages.keys()]) if (k.startsWith(`${where.key}|`)) db.pages.delete(k); },
    },
    rolePageAccess: {
      createMany: async ({ data }: { data: { roleKey: string; pageId: string; allowed: boolean }[] }) => { for (const d of data) db.pages.set(`${d.roleKey}|${d.pageId}`, d.allowed); },
      upsert: async ({ create }: { create: { roleKey: string; pageId: string; allowed: boolean } }) => { db.pages.set(`${create.roleKey}|${create.pageId}`, create.allowed); },
    },
    user: {
      count: async ({ where }: { where: { role: string } }) => db.users.filter((u) => u.role === where.role).length,
      groupBy: async () => { const m = new Map<string, number>(); for (const u of db.users) m.set(u.role, (m.get(u.role) ?? 0) + 1); return [...m].map(([role, n]) => ({ role, _count: { _all: n } })); },
    },
    auditLog: { create: async ({ data }: { data: (typeof db.audits)[number] }) => { db.audits.push(data); } },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  return { prisma };
});

const store = await import("./store");

const seed = () => {
  db.roles.clear(); db.pages.clear(); db.users.length = 0; db.audits.length = 0; db.reads = 0;
  const now = new Date();
  for (const [key, label] of [["admin", "Admin"], ["manager", "Manager"], ["supervisor", "Supervisor"], ["user", "User"]]) db.roles.set(key, { key, label, baseRole: key, builtin: true, createdAt: now, updatedAt: now });
  db.roles.set("leads", { key: "leads", label: "Leads", baseRole: "manager", builtin: false, createdAt: now, updatedAt: now });
  db.roles.set("guest", { key: "guest", label: "Guest", baseRole: "user", builtin: false, createdAt: now, updatedAt: now });
  db.pages.set("leads|dora", true); db.pages.set("guest|activity", true);
  store.invalidateRoleCache();
};
beforeEach(seed);
const admin = (id: number) => ({ id, unrestricted: true, roleKey: "admin", baseRole: "admin", canTick: () => true });
const fails = async (p: Promise<unknown>) => p.then(() => null, (e) => e as InstanceType<typeof store.RoleError>);

describe("reads", () => {
  it("caches for a few seconds and re-reads after a write", async () => {
    await store.loadRoles(1000); await store.loadRoles(2000);
    expect(db.reads).toBe(1);
    await store.loadRoles(1000 + 11_000);
    expect(db.reads).toBe(2);
    await store.createRole(admin(1), { label: "Ops", baseRole: "user" });
    await store.loadRoles(Date.now());
    expect(db.reads).toBeGreaterThanOrEqual(3);
  });
  it("resolves a role with its explicit rows, and fails CLOSED for a key with no row (plain user, no page access)", async () => {
    expect(await store.resolveRoleAccess("guest")).toMatchObject({ key: "guest", builtin: false, baseRole: "user", pages: { activity: true } });
    expect(await store.resolveRoleAccess("ghost")).toEqual({ key: "ghost", builtin: false, baseRole: "user", pages: {} });
  });
  it("built-in keys map to themselves without a query; custom keys map to their base", async () => {
    expect(await store.baseRoleFor("manager")).toBe("manager");
    expect(db.reads).toBe(0);
    expect(await store.baseRoleFor("leads")).toBe("manager");
    expect(await store.baseRoleFor("guest")).toBe("user");
    expect(await store.baseRoleFor("ghost")).toBe("user");
  });
  it("counts accounts per role", async () => {
    db.users.push({ role: "leads" }, { role: "leads" }, { role: "user" });
    expect(await store.countUsersByRole()).toEqual({ leads: 2, user: 1 });
  });
});

describe("createRole", () => {
  it("creates a custom role with a slug key, audited, with no pages by default", async () => {
    const r = await store.createRole(admin(7), { label: "  Release Captains ", baseRole: "supervisor" });
    expect(r).toMatchObject({ key: "release-captains", label: "Release Captains", baseRole: "supervisor", builtin: false, pages: {} });
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({ action: "role.created", resourceId: "release-captains", userId: 7, beforeState: null });
    expect(JSON.parse(db.audits[0].afterState as string)).toMatchObject({ key: "release-captains", baseRole: "supervisor" });
  });
  it("can copy another role's effective pages (a built-in with no rows copies every page)", async () => {
    const r = await store.createRole(admin(1), { label: "Copycat", baseRole: "manager", copyFrom: "manager" });
    expect(r.pages.dora).toBe(true);
    expect(r.pages["team-roster"]).toBe(true);
    const g = await store.createRole(admin(1), { label: "Copy Guest", baseRole: "user", copyFrom: "guest" });
    expect(Object.keys(g.pages).sort()).toEqual(["activity", "team-performance"]); // a copy stores Team Performance explicitly, so a denial is carried over
  });
  it("rejects: admin base, built-in names, duplicates (case-insensitive), bad names, unknown copy source", async () => {
    expect((await fails(store.createRole(admin(1), { label: "X1", baseRole: "admin" })))?.status).toBe(422);
    expect((await fails(store.createRole(admin(1), { label: "Admin", baseRole: "user" })))?.status).toBe(409);
    expect((await fails(store.createRole(admin(1), { label: "manager", baseRole: "user" })))?.status).toBe(409);
    expect((await fails(store.createRole(admin(1), { label: "LEADS", baseRole: "manager" })))?.status).toBe(409);
    expect((await fails(store.createRole(admin(1), { label: "<b>", baseRole: "user" })))?.status).toBe(422);
    expect((await fails(store.createRole(admin(1), { label: "Fine", baseRole: "user", copyFrom: "nope" })))?.status).toBe(422);
    expect(db.audits).toEqual([]);
  });
  it("enforces the maximum number of roles", async () => {
    for (let i = 0; i < 50; i++) db.roles.set(`r${i}`, { key: `r${i}`, label: `R${i}`, baseRole: "user", builtin: false, createdAt: new Date(), updatedAt: new Date() });
    store.invalidateRoleCache();
    expect((await fails(store.createRole(admin(1), { label: "One More", baseRole: "user" })))?.message).toMatch(/At most 50/);
  });
});

describe("updateRole", () => {
  it("never changes Admin", async () => {
    expect((await fails(store.updateRole(admin(1), "admin", { pages: { dora: false } })))?.status).toBe(403);
    expect(db.audits).toEqual([]);
  });
  it("a built-in role: only its pages can change (name and base are fixed)", async () => {
    expect((await fails(store.updateRole(admin(1), "manager", { label: "Boss" })))?.status).toBe(422);
    expect((await fails(store.updateRole(admin(1), "manager", { baseRole: "user" })))?.status).toBe(422);
    const r = await store.updateRole(admin(1), "manager", { pages: { risks: false } });
    expect(r.pages.risks).toBe(false);
    expect(r.label).toBe("Manager");
  });
  it("a custom role: rename, re-base and page changes, audited with before and after", async () => {
    const r = await store.updateRole(admin(9), "leads", { label: "Team Leads", baseRole: "supervisor", pages: { dora: false, risks: true } });
    expect(r).toMatchObject({ label: "Team Leads", baseRole: "supervisor" });
    expect(r.pages).toMatchObject({ dora: false, risks: true });
    const a = db.audits.at(-1)!;
    expect(a).toMatchObject({ action: "role.updated", resourceId: "leads", userId: 9 });
    expect(JSON.parse(a.beforeState as string)).toMatchObject({ label: "Leads", baseRole: "manager", pages: { dora: true } });
    expect(JSON.parse(a.afterState as string)).toMatchObject({ label: "Team Leads", baseRole: "supervisor", pages: { dora: false, risks: true } });
  });
  it("rejects an admin base, a duplicate name, unknown or fixed pages, non-boolean values and a missing role", async () => {
    expect((await fails(store.updateRole(admin(1), "leads", { baseRole: "admin" })))?.status).toBe(422);
    expect((await fails(store.updateRole(admin(1), "leads", { label: "guest" })))?.status).toBe(409);
    expect((await fails(store.updateRole(admin(1), "leads", { pages: { nope: true } })))?.status).toBe(422);
    expect((await fails(store.updateRole(admin(1), "leads", { pages: { dora: "yes" } })))?.status).toBe(422);
    expect((await fails(store.updateRole(admin(1), "ghost", { pages: {} })))?.status).toBe(404);
    expect(db.audits).toEqual([]);
  });
});

describe("deleteRole", () => {
  it("refuses a built-in role and a missing one", async () => {
    for (const k of ["admin", "manager", "supervisor", "user"]) expect((await fails(store.deleteRole(admin(1), k)))?.status, k).toBe(403);
    expect((await fails(store.deleteRole(admin(1), "ghost")))?.status).toBe(404);
  });
  it("refuses a role that accounts still hold, saying how many, and deletes an unused one with its page rows, audited", async () => {
    db.users.push({ role: "guest" }, { role: "guest" });
    const e = await fails(store.deleteRole(admin(1), "guest"));
    expect(e).toMatchObject({ status: 409 });
    expect(e?.message).toMatch(/^2 accounts have this role/);
    expect(db.roles.has("guest")).toBe(true);
    db.users.length = 0;
    await store.deleteRole(admin(5), "guest");
    expect(db.roles.has("guest")).toBe(false);
    expect(db.pages.has("guest|activity")).toBe(false);
    expect(db.audits.at(-1)).toMatchObject({ action: "role.deleted", resourceId: "guest", userId: 5, afterState: null });
  });
});

describe("delegated actors (non-admin)", () => {
  const lead = (canTick: (id: string) => boolean = () => true) => ({ id: 9, unrestricted: false, roleKey: "leads", baseRole: "manager", canTick });
  it("cannot change or delete their own role", async () => {
    expect((await fails(store.updateRole(lead(), "leads", { pages: { dora: false } })))?.status).toBe(403);
    expect((await fails(store.deleteRole(lead(), "leads")))?.status).toBe(403);
  });
  it("cannot tick a page they do not hold, but can close one", async () => {
    const mine = lead((id) => id === "dora");
    expect((await fails(store.updateRole(mine, "guest", { pages: { "user-access": true } })))?.status).toBe(403);
    expect(await fails(store.updateRole(mine, "guest", { pages: { dora: true, activity: false } }))).toBeNull();
  });
  it("cannot base a role above their own level", async () => {
    expect((await fails(store.createRole({ ...lead(), baseRole: "supervisor" }, { label: "Big", baseRole: "manager" })))?.status).toBe(403);
    expect(await fails(store.createRole({ ...lead(), baseRole: "supervisor" }, { label: "Small", baseRole: "user" }))).toBeNull();
    expect((await fails(store.updateRole({ ...lead(), baseRole: "supervisor" }, "guest", { baseRole: "manager" })))?.status).toBe(403);
  });
  it("copies only what they could tick themselves", async () => {
    db.pages.set("leads|user-access", true);
    const r = await store.createRole(lead((id) => id !== "user-access"), { label: "Clone", baseRole: "user", copyFrom: "leads" });
    expect(r.pages["user-access"]).not.toBe(true);
  });
});
