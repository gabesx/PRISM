import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ roles: {} as Record<string, { key: string; builtin: boolean; baseRole: string; pages: Record<string, boolean> }> }));
vi.mock("./store", () => ({
  resolveRoleAccess: async (key: string) => access.roles[key] ?? { key, builtin: false, baseRole: "user", pages: {} },
}));

const { canAssignRole, canManageAccount, roleConfersAdministration, roleActorFor } = await import("./delegation");

const user = (role: string, id = 5) => ({ id, role }) as never;
beforeEach(() => {
  access.roles = {
    manager: { key: "manager", builtin: true, baseRole: "manager", pages: {} },
    user: { key: "user", builtin: true, baseRole: "user", pages: {} },
    leads: { key: "leads", builtin: false, baseRole: "manager", pages: { "user-access": true } },
    editors: { key: "editors", builtin: false, baseRole: "manager", pages: { general: true } },
    supervisor: { key: "supervisor", builtin: true, baseRole: "supervisor", pages: {} },
    guest: { key: "guest", builtin: false, baseRole: "user", pages: { activity: true } },
  };
});

describe("roleConfersAdministration", () => {
  it("is true for admin and for roles with a ticked capability page, false otherwise", async () => {
    expect(await roleConfersAdministration("admin")).toBe(true);
    expect(await roleConfersAdministration("leads")).toBe(true);
    expect(await roleConfersAdministration("editors")).toBe(true);
    expect(await roleConfersAdministration("manager")).toBe(false);
    expect(await roleConfersAdministration("guest")).toBe(false);
  });
});

describe("canManageAccount", () => {
  it("lets admin manage anyone", async () => {
    expect((await canManageAccount(user("admin"), { id: 1, role: "admin" })).ok).toBe(true);
  });
  it("stops a delegate touching an admin or another delegate, but not an ordinary account or themselves", async () => {
    const lead = user("manager", 5);
    expect((await canManageAccount(lead, { id: 1, role: "admin" })).ok).toBe(false);
    expect((await canManageAccount(lead, { id: 2, role: "leads" })).ok).toBe(false);
    expect((await canManageAccount(lead, { id: 3, role: "guest" })).ok).toBe(true);
    expect((await canManageAccount(lead, { id: 5, role: "leads" })).ok).toBe(true);
  });
});

describe("canAssignRole", () => {
  it("refuses admin and administration roles for a delegate", async () => {
    const lead = user("manager");
    expect((await canAssignRole(lead, "admin")).ok).toBe(false);
    expect((await canAssignRole(lead, "leads")).ok).toBe(false);
    expect((await canAssignRole(lead, "editors")).ok).toBe(false);
  });
  it("allows ordinary roles at or below their own level, refuses above it", async () => {
    expect((await canAssignRole(user("manager"), "manager")).ok).toBe(true);
    expect((await canAssignRole(user("manager"), "guest")).ok).toBe(true);
    expect((await canAssignRole(user("supervisor"), "manager")).ok).toBe(false);
    expect((await canAssignRole(user("user"), "supervisor")).ok).toBe(false);
  });
  it("lets admin assign anything", async () => {
    expect((await canAssignRole(user("admin"), "admin")).ok).toBe(true);
  });
});

describe("roleActorFor", () => {
  it("is unrestricted for admin; for others canTick follows the role's own pages", async () => {
    expect((await roleActorFor(user("admin"))).unrestricted).toBe(true);
    const a = await roleActorFor({ id: 5, role: "manager", roleKey: "leads", extraPermissions: JSON.stringify(["manage_users"]) } as never); // the session user carries the permissions its role grants
    expect(a.unrestricted).toBe(false);
    expect(a.roleKey).toBe("leads");
    expect(a.canTick("user-access")).toBe(true);
    expect(a.canTick("roles-access")).toBe(false);
  });
  it("a delegate can tick PRISM Integration for a role only if they hold prism_manage themselves", async () => {
    const without = await roleActorFor({ id: 8, role: "manager", roleKey: "manager", extraPermissions: JSON.stringify(["manage_users"]) } as never);
    expect(without.canTick("prism-settings")).toBe(false);
    const withCap = await roleActorFor({ id: 9, role: "manager", roleKey: "manager", extraPermissions: JSON.stringify(["prism_manage"]) } as never);
    expect(withCap.canTick("prism-settings")).toBe(true);
  });
  it("a role that grants PRISM Integration counts as an administration role, so a non-admin cannot assign it", async () => {
    const { roleConfersAdministration } = await import("./delegation");
    access.roles["prism-admins"] = { key: "prism-admins", builtin: false, baseRole: "manager", pages: { "prism-settings": true } } as never;
    expect(await roleConfersAdministration("prism-admins")).toBe(true);
    access.roles.reviewers = { key: "reviewers", builtin: false, baseRole: "user", pages: { "prism-home": true } } as never;
    expect(await roleConfersAdministration("reviewers")).toBe(false);
  });
  it("a delegate can tick the PRISM list for a role only if they hold PRISM access themselves (you cannot grant what you do not have)", async () => {
    const without = await roleActorFor({ id: 6, role: "manager", roleKey: "manager", extraPermissions: null } as never); // the page is open by default for the built-in role...
    expect(without.canTick("prism-home")).toBe(false); // ...but they do not hold the capability
    const withCap = await roleActorFor({ id: 7, role: "manager", roleKey: "manager", extraPermissions: JSON.stringify(["prism_access"]) } as never);
    expect(withCap.canTick("prism-home")).toBe(true);
  });
});
