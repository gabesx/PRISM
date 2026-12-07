import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_CATALOG } from "./catalog";

const store = vi.hoisted(() => ({ roles: new Map<string, unknown>(), fail: false }));
vi.mock("./store", () => ({ resolveRoleAccess: async (key: string) => { if (store.fail) throw new Error("db down"); return store.roles.get(key) ?? { key, builtin: false, baseRole: "user", pages: {} }; } }));
const { deniedPagesFor } = await import("./access");

beforeEach(() => { store.roles.clear(); store.fail = false; });

describe("deniedPagesFor", () => {
  it("never restricts an admin", async () => {
    store.roles.set("admin", { key: "admin", builtin: true, baseRole: "admin", pages: { activity: false } });
    expect(await deniedPagesFor({ role: "admin" })).toEqual([]);
  });
  it("if the roles cannot be read: built-ins stay unrestricted, a custom role is denied every page", async () => {
    store.fail = true;
    expect(await deniedPagesFor({ role: "manager" })).toEqual([]);
    expect(await deniedPagesFor({ role: "user", roleKey: "guest" })).toEqual(PAGE_CATALOG.map((p) => p.id));
  });
});
