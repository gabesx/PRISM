import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_CATALOG } from "./catalog";

const store = vi.hoisted(() => ({ roles: new Map<string, unknown>(), fail: false }));
vi.mock("./store", () => ({ resolveRoleAccess: async (key: string) => { if (store.fail) throw new Error("db down"); return store.roles.get(key) ?? { key, builtin: false, baseRole: "user", pages: {} }; } }));
const { deniedPagesFor } = await import("./access");

beforeEach(() => { store.roles.clear(); store.fail = false; });

describe("deniedPagesFor", () => {
  it("never restricts an admin", async () => {
    store.roles.set("admin", { key: "admin", builtin: true, baseRole: "admin", pages: { dora: false } });
    expect(await deniedPagesFor({ role: "admin" })).toEqual([]);
  });
  it("a built-in role with no rows is not restricted (nothing changes for it); explicit denials apply", async () => {
    // only the pages that grant administration are closed by default (they open on an explicit tick only)
    const CAP = ["auth", "branding", "general", "roles-access", "user-access"];
    store.roles.set("manager", { key: "manager", builtin: true, baseRole: "manager", pages: {} });
    expect((await deniedPagesFor({ role: "manager" })).sort()).toEqual(CAP);
    store.roles.set("manager", { key: "manager", builtin: true, baseRole: "manager", pages: { dora: false } });
    expect((await deniedPagesFor({ role: "manager" })).sort()).toEqual([...CAP, "dora"].sort());
    store.roles.set("manager", { key: "manager", builtin: true, baseRole: "manager", pages: { "user-access": true } });
    expect(await deniedPagesFor({ role: "manager" })).not.toContain("user-access");
  });
  it("a custom role is judged by its own key (the session carries it as roleKey), and no row means denied", async () => {
    store.roles.set("guest", { key: "guest", builtin: false, baseRole: "user", pages: { activity: true } });
    const denied = await deniedPagesFor({ role: "user", roleKey: "guest" });
    expect(denied).not.toContain("activity");
    expect(denied).toContain("dora");
    expect(denied.length).toBe(PAGE_CATALOG.length - 2); // all but activity and the default-open Team Performance
  });
  it("if the roles cannot be read: built-ins stay unrestricted, a custom role is denied every page", async () => {
    store.fail = true;
    expect(await deniedPagesFor({ role: "manager" })).toEqual([]);
    expect(await deniedPagesFor({ role: "user", roleKey: "guest" })).toEqual(PAGE_CATALOG.map((p) => p.id));
  });
});
