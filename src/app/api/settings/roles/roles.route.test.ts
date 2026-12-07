import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The roles routes: who may call them, what they validate and how store errors map to statuses. The store itself is covered by lib/roles/store.test.ts.
const state = vi.hoisted(() => ({ actor: null as null | { id: number }, calls: [] as string[], fail: null as null | Error }));
vi.mock("@/lib/auth", () => ({ requirePermission: async (p: string) => { state.calls.push(`perm:${p}`); return state.actor; } }));
vi.mock("@/lib/roles/delegation", () => ({ roleActorFor: async (u: { id: number }) => ({ id: u.id, unrestricted: true, roleKey: "admin", baseRole: "admin", canTick: () => true }) }));
vi.mock("@/lib/roles/store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/roles/store")>();
  const view = (key: string, over: Record<string, unknown> = {}) => ({ key, label: key, baseRole: "user", builtin: false, pages: {}, createdAt: new Date(), updatedAt: new Date(), ...over });
  const maybeFail = () => { if (state.fail) throw state.fail; };
  return {
    ...real,
    loadRolesFresh: async () => new Map([["admin", view("admin", { builtin: true, baseRole: "admin" })], ["manager", view("manager", { builtin: true, baseRole: "manager", pages: { dora: false } })], ["guest", view("guest", { pages: { activity: true } })]]),
    countUsersByRole: async () => ({ admin: 2, guest: 1 }),
    createRole: async (actor: { id: number }, input: unknown) => { state.calls.push(`create:${actor.id}:${JSON.stringify(input)}`); maybeFail(); return view("ops", { label: "Ops", baseRole: "manager" }); },
    updateRole: async (actor: { id: number }, key: string, input: unknown) => { state.calls.push(`update:${actor.id}:${key}:${JSON.stringify(input)}`); maybeFail(); return view(key); },
    deleteRole: async (actor: { id: number }, key: string) => { state.calls.push(`delete:${actor.id}:${key}`); maybeFail(); },
  };
});

const { RoleError } = await import("@/lib/roles/store");
const list = await import("./route");
const one = await import("./[key]/route");
const req = (method: string, body?: unknown) => new NextRequest("http://localhost/api/settings/roles", { method, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (key: string) => ({ params: Promise.resolve({ key }) });

beforeEach(() => { state.actor = { id: 7 }; state.calls = []; state.fail = null; });

describe("authorization: manage_roles only, and nothing is read or written without it", () => {
  it("every route answers 403 without the permission and touches nothing", async () => {
    state.actor = null;
    for (const res of [await list.GET(), await list.POST(req("POST", { label: "X1", baseRole: "user" })), await one.PATCH(req("PATCH", { pages: {} }), ctx("guest")), await one.DELETE(req("DELETE"), ctx("guest"))]) {
      expect(res.status).toBe(403);
    }
    expect(state.calls.every((c) => c.startsWith("perm:manage_roles"))).toBe(true);
  });
});

describe("GET /api/settings/roles", () => {
  it("lists roles with user counts, stored rows, the resolved access, the page catalog and what each base role reaches; never cached", async () => {
    const res = await list.GET();
    const body = await res.json();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(body.roles.map((r: { key: string }) => r.key)).toEqual(["admin", "manager", "guest"]);
    const guest = body.roles.find((r: { key: string }) => r.key === "guest");
    expect(guest).toMatchObject({ userCount: 1, pages: { activity: true }, builtin: false });
    expect(guest.effective.activity).toBe(true);
    expect(guest.effective.dora).toBe(false); // custom role, no row
    expect(guest.effective["team-performance"]).toBe(true); // open by default
    const manager = body.roles.find((r: { key: string }) => r.key === "manager");
    expect(manager.effective.dora).toBe(false); // explicit deny
    expect(manager.effective.risks).toBe(true); // built-in, no row
    expect(body.roles.find((r: { key: string }) => r.key === "admin").effective["roles-access"]).toBe(true);
    expect(body.pages.length).toBeGreaterThan(30);
    expect(body.customBases).toEqual(["manager", "supervisor", "user"]);
    expect(body.baseMenus.user).not.toContain("dora");
    expect(body.baseMenus.admin).toContain("roles-access");
  });
});

describe("POST /api/settings/roles", () => {
  it("creates a role as the acting admin and answers 201", async () => {
    const res = await list.POST(req("POST", { label: "Ops", baseRole: "manager", copyFrom: "manager" }));
    expect(res.status).toBe(201);
    expect(state.calls).toContain('create:7:{"label":"Ops","baseRole":"manager","copyFrom":"manager"}');
    expect((await res.json()).role).toMatchObject({ key: "ops", builtin: false });
  });
  it("rejects unknown fields and bad JSON before anything is created", async () => {
    expect((await list.POST(req("POST", { label: "Ops", baseRole: "user", isAdmin: true }))).status).toBe(422);
    expect((await list.POST(new NextRequest("http://localhost/api/settings/roles", { method: "POST", body: "{not json" }))).status).toBe(400);
    expect(state.calls.some((c) => c.startsWith("create:"))).toBe(false);
  });
  it("maps a store refusal to its status and an unexpected failure to a generic 500 with no detail", async () => {
    state.fail = new RoleError(409, 'A role named "Ops" already exists.');
    expect((await list.POST(req("POST", { label: "Ops", baseRole: "user" }))).status).toBe(409);
    state.fail = new Error("connection string leaked: postgres://secret");
    const res = await list.POST(req("POST", { label: "Ops", baseRole: "user" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});

describe("PATCH and DELETE /api/settings/roles/[key]", () => {
  it("updates only label, baseRole and pages, as the acting admin", async () => {
    const res = await one.PATCH(req("PATCH", { label: "Team Leads", pages: { dora: true } }), ctx("leads"));
    expect(res.status).toBe(200);
    expect(state.calls).toContain('update:7:leads:{"label":"Team Leads","pages":{"dora":true}}');
    expect((await one.PATCH(req("PATCH", { builtin: true }), ctx("leads"))).status).toBe(422);
    expect((await one.PATCH(req("PATCH", { key: "x" }), ctx("leads"))).status).toBe(422);
  });
  it("Admin cannot be changed, a built-in cannot be deleted and a role in use cannot be deleted (the store's refusals pass through)", async () => {
    state.fail = new RoleError(403, "The Admin role always has access to everything and cannot be changed.");
    expect((await one.PATCH(req("PATCH", { pages: { dora: false } }), ctx("admin"))).status).toBe(403);
    state.fail = new RoleError(403, "A built-in role cannot be deleted.");
    expect((await one.DELETE(req("DELETE"), ctx("manager"))).status).toBe(403);
    state.fail = new RoleError(409, "2 accounts have this role (including deactivated accounts). Move them to another role first.");
    const res = await one.DELETE(req("DELETE"), ctx("guest"));
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/^2 accounts have this role/);
  });
  it("deletes an unused custom role as the acting admin", async () => {
    const res = await one.DELETE(req("DELETE"), ctx("guest"));
    expect(res.status).toBe(200);
    expect(state.calls).toContain("delete:7:guest");
  });
});
