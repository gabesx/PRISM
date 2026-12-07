import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";

type Access = { key: string; builtin: boolean; baseRole: string; pages: Record<string, boolean> };
const state = vi.hoisted(() => ({ calls: 0, roles: new Map<string, unknown>(), fail: false }));
vi.mock("./store", () => ({
  resolveRoleAccess: async (key: string) => {
    state.calls++;
    if (state.fail) throw new Error("db down");
    return state.roles.get(key) ?? { key, builtin: false, baseRole: "user", pages: {} };
  },
}));
const { applyRoleBase, roleKeyOf } = await import("./session");
const { permissionsFor, hasPermission } = await import("@/lib/permissions");

const user = (role: string, extra: string | null = null) => ({ id: 1, role, extraPermissions: extra } as unknown as User);
const setRole = (a: Access) => state.roles.set(a.key, a);
beforeEach(() => {
  state.calls = 0; state.fail = false; state.roles.clear();
  setRole({ key: "manager", builtin: true, baseRole: "manager", pages: {} });
  setRole({ key: "supervisor", builtin: true, baseRole: "supervisor", pages: {} });
  setRole({ key: "user", builtin: true, baseRole: "user", pages: {} });
  setRole({ key: "leads", builtin: false, baseRole: "manager", pages: { "data-health": true } });
  setRole({ key: "guest", builtin: false, baseRole: "user", pages: { activity: true } });
});

describe("PRISM access through a role (the Pull Request List tick grants prism_access)", () => {
  const { hasCapability } = { hasCapability: (u: User, c: string) => hasPermission(u, c) };
  it("a custom role with the PRISM list ticked can open PRISM; without the tick it cannot; a built-in role gets it only from an explicit tick", async () => {
    setRole({ key: "reviewers", builtin: false, baseRole: "user", pages: { "prism-home": true } });
    setRole({ key: "outsiders", builtin: false, baseRole: "user", pages: {} });
    expect(hasCapability(await applyRoleBase(user("reviewers")), "prism_access")).toBe(true);
    expect(hasCapability(await applyRoleBase(user("outsiders")), "prism_access")).toBe(false);
    expect(hasCapability(await applyRoleBase(user("manager")), "prism_access")).toBe(false);
    setRole({ key: "manager", builtin: true, baseRole: "manager", pages: { "prism-home": true } });
    expect(hasCapability(await applyRoleBase(user("manager")), "prism_access")).toBe(true);
  });
  it("the Pull Request List tick alone never grants administration of the integration; the PRISM Integration tick does (and a person's own extra permission still works with no tick)", async () => {
    setRole({ key: "reviewers", builtin: false, baseRole: "user", pages: { "prism-home": true } });
    expect(hasPermission(await applyRoleBase(user("reviewers")), "prism_manage")).toBe(false);
    setRole({ key: "prism-admins", builtin: false, baseRole: "manager", pages: { "prism-settings": true } });
    const a = await applyRoleBase(user("prism-admins"));
    expect(hasPermission(a, "prism_manage")).toBe(true);
    expect(hasPermission(a, "prism_access")).toBe(false); // administering is not opening the pull requests
    expect(hasPermission(await applyRoleBase(user("user", JSON.stringify(["prism_access"]))), "prism_access")).toBe(true);
  });
  it("revoking the tick removes the capability on the next request (nothing is stored on the account)", async () => {
    setRole({ key: "reviewers", builtin: false, baseRole: "user", pages: { "prism-home": true } });
    expect(hasPermission(await applyRoleBase(user("reviewers")), "prism_access")).toBe(true);
    setRole({ key: "reviewers", builtin: false, baseRole: "user", pages: { "prism-home": false } });
    expect(hasPermission(await applyRoleBase(user("reviewers")), "prism_access")).toBe(false);
  });
});

describe("applyRoleBase", () => {
  it("Admin passes through untouched with no lookup (its permissions come from its own role)", async () => {
    const u = user("admin");
    expect(await applyRoleBase(u)).toBe(u);
    expect(state.calls).toBe(0);
    expect(hasPermission(u, "manage_roles")).toBe(true);
  });
  it("a built-in role with nothing ticked is returned as is: the same account, the same permissions", async () => {
    for (const r of ["manager", "supervisor", "user"]) {
      const u = user(r);
      expect(await applyRoleBase(u)).toBe(u);
    }
  });
  it("a built-in role gets a permission only from an explicit tick, and nothing else changes", async () => {
    setRole({ key: "manager", builtin: true, baseRole: "manager", pages: { "user-access": true, dora: true } });
    const out = await applyRoleBase(user("manager"));
    expect(out.role).toBe("manager");
    expect(out.roleKey).toBeUndefined();
    expect(hasPermission(out, "manage_users")).toBe(true);
    expect(hasPermission(out, "manage_settings")).toBe(false);
    expect(hasPermission(out, "manage_roles")).toBe(false);
    expect(hasPermission(out, "access_performance")).toBe(true);
  });
  it("a custom role is carried as its base role, keeping the real key, and gets its ticked permissions", async () => {
    setRole({ key: "leads", builtin: false, baseRole: "manager", pages: { "user-access": true } });
    const out = await applyRoleBase(user("leads"));
    expect(out.role).toBe("manager");
    expect(out.roleKey).toBe("leads");
    expect(roleKeyOf(out)).toBe("leads");
    expect(roleKeyOf(user("manager"))).toBe("manager");
    expect(permissionsFor(out).sort()).toEqual([...permissionsFor(user("manager")), "manage_users"].sort());
  });
  it("without ticks a custom role gets exactly its base role's permissions (Leads = manager, Guest = user)", async () => {
    expect(permissionsFor(await applyRoleBase(user("leads")))).toEqual(permissionsFor(user("manager")));
    expect(permissionsFor(await applyRoleBase(user("guest")))).toEqual(permissionsFor(user("user")));
    expect(hasPermission(await applyRoleBase(user("guest")), "access_performance")).toBe(false);
  });
  it("keeps the account's own extra permissions and adds the role's, without duplicates", async () => {
    setRole({ key: "leads", builtin: false, baseRole: "manager", pages: { "user-access": true, general: true } });
    const out = await applyRoleBase(user("leads", JSON.stringify(["delivery_configure", "manage_users"])));
    expect(JSON.parse(out.extraPermissions as string).sort()).toEqual(["delivery_configure", "manage_settings", "manage_users"]);
    expect(await applyRoleBase(user("leads", "not json"))).toMatchObject({ role: "manager" });
  });
  it("never becomes admin, whatever a stored base says", async () => {
    setRole({ key: "sneaky", builtin: false, baseRole: "admin", pages: { "user-access": true } });
    const out = await applyRoleBase(user("sneaky"));
    expect(out.role).toBe("user");
  });
  it("if the role cannot be read: a custom role is a plain user with nothing granted, a built-in role is unchanged", async () => {
    state.fail = true;
    const custom = await applyRoleBase(user("leads"));
    expect(custom.role).toBe("user");
    expect(custom.roleKey).toBe("leads");
    expect(hasPermission(custom, "manage_users")).toBe(false);
    const m = user("manager");
    expect(await applyRoleBase(m)).toBe(m);
  });
  it("an unknown role key is a plain user with no page access, never anything broader", async () => {
    const out = await applyRoleBase(user("ghost"));
    expect(out.role).toBe("user");
    expect(permissionsFor(out)).toEqual([]);
  });
});
