import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import { buildNav } from "@/lib/nav";
import {
  BUILTIN_ROLE_KEYS, CUSTOM_BASE_ROLES, PAGE_CATALOG, deniedPageIds as deniedFeatureIds, isKnownPageId, pageAccessAllows, slugifyRoleKey,
  validateBaseRole, validatePageMap, validateRoleLabel, type RoleAccess,
} from "./catalog";

const role = (over: Partial<RoleAccess> & { key: string }): RoleAccess => ({ builtin: false, baseRole: "user", pages: {}, ...over });
const migration = readFileSync("prisma/migrations/20261215000000_roles_and_page_access/migration.sql", "utf8");
const seeded = (key: string) => [...migration.matchAll(new RegExp(`\\('${key}', '([a-z0-9-]+)', true\\)`, "g"))].map((m) => m[1]);

describe("page catalog", () => {
  it("includes Roles & Access under Settings, and the built-in role keys are the four known ones", () => {
    expect(PAGE_CATALOG.find((p) => p.id === "roles-access")).toMatchObject({ group: "Settings", path: "/settings/roles" });
    expect([...BUILTIN_ROLE_KEYS]).toEqual(["admin", "manager", "supervisor", "user"]);
    expect([...CUSTOM_BASE_ROLES]).not.toContain("admin");
  });
});

describe("pageAccessAllows", () => {
  it("admin opens everything, whatever rows say, and unknown pages are never open", () => {
    const admin = role({ key: "admin", builtin: true, baseRole: "admin", pages: { dora: false } });
    for (const p of PAGE_CATALOG) expect(pageAccessAllows(admin, p.id), p.id).toBe(true);
    expect(pageAccessAllows(role({ key: "manager", builtin: true, baseRole: "manager" }), "no-such-page")).toBe(false);
  });
});

describe("the seeded Leads and Guest roles", () => {
  it("neither seeded role can be based on admin", () => {
    expect(migration).toMatch(/\('leads', 'Leads', 'manager', false\)/);
    expect(migration).toMatch(/\('guest', 'Guest', 'user', false\)/);
  });
});

describe("validation", () => {
  it("makes a stable key from a name", () => {
    expect(slugifyRoleKey("Leads")).toBe("leads");
    expect(slugifyRoleKey("  Release  Captains! ")).toBe("release-captains");
    expect(slugifyRoleKey("123 team")).toMatch(/^r-123-team$/);
    expect(slugifyRoleKey("x".repeat(80)).length).toBeLessThanOrEqual(40);
  });
  it("accepts a clean name and rejects empty, short, long, control and angle-bracket names", () => {
    expect(validateRoleLabel("Leads")).toBeNull();
    for (const bad of ["", " ", "a", "x".repeat(61), "bad<name>", "line\nbreak", 5, null]) expect(validateRoleLabel(bad), String(bad)).not.toBeNull();
  });
  it("a custom role can be based on manager, supervisor or user but never admin", () => {
    for (const b of ["manager", "supervisor", "user"]) expect(validateBaseRole(b)).toBe(true);
    for (const b of ["admin", "root", "", null, 1]) expect(validateBaseRole(b)).toBe(false);
  });
});


describe("permission grants from ticked pages", () => {
  const mgr = (pages: Record<string, boolean>) => role({ key: "manager", builtin: true, baseRole: "manager", pages });
  it("a role gets a permission only from an explicit tick of the page that grants it", async () => {
    const { rolePermissions, PAGE_GRANTS } = await import("./catalog");
    expect(PAGE_GRANTS).toEqual({ "user-access": ["manage_users"], "roles-access": ["manage_roles"], general: ["manage_settings"], branding: ["manage_settings"], auth: ["manage_settings"], "prism-home": ["prism_access"], "prism-settings": ["prism_manage"] });
    expect(rolePermissions(mgr({}))).toEqual([]); // the built-in default (no rows) grants nothing
    expect(rolePermissions(mgr({ "user-access": true }))).toEqual(["manage_users"]);
    expect(rolePermissions(mgr({ "user-access": false, dora: true }))).toEqual([]);
    expect(rolePermissions(mgr({ "user-access": true, "roles-access": true, general: true, branding: true })).sort()).toEqual(["manage_roles", "manage_settings", "manage_users"]);
    expect(rolePermissions(role({ key: "leads", baseRole: "manager", pages: { "user-access": true } }))).toEqual(["manage_users"]);
  });
  it("ticking the PRISM Pull Request List grants the capability to open PRISM (and nothing else), for built-in and custom roles", async () => {
    const { rolePermissions } = await import("./catalog");
    expect(rolePermissions(mgr({ "prism-home": true }))).toEqual(["prism_access"]);
    expect(rolePermissions(role({ key: "reviewers", baseRole: "user", pages: { "prism-home": true } }))).toEqual(["prism_access"]);
    expect(rolePermissions(mgr({ "prism-home": false }))).toEqual([]);
    expect(rolePermissions(mgr({ "prism-home": true, "prism-settings": false }))).toEqual(["prism_access"]);
  });
  it("ticking PRISM Integration grants prism_manage (administration of the integration), and only that; it is a delegated, administration-level permission", async () => {
    const { rolePermissions, hasDelegatedPermission } = await import("./catalog");
    expect(rolePermissions(mgr({ "prism-settings": true }))).toEqual(["prism_manage"]);
    expect(rolePermissions(role({ key: "prism-admins", baseRole: "manager", pages: { "prism-settings": true, "prism-home": true } })).sort()).toEqual(["prism_access", "prism_manage"]);
    expect(rolePermissions(mgr({ "prism-settings": false }))).toEqual([]);
    expect(hasDelegatedPermission(["prism_manage"])).toBe(true);
    expect(hasDelegatedPermission(["prism_access"])).toBe(false);
  });
  it("the PRISM list stays open by default for built-in roles (people given the capability one by one keep the page) and closed by default for a custom role", async () => {
    const { pageAccessAllows } = await import("./catalog");
    expect(pageAccessAllows(mgr({}), "prism-home")).toBe(true);
    expect(pageAccessAllows(mgr({ "prism-home": false }), "prism-home")).toBe(false);
    expect(pageAccessAllows(role({ key: "reviewers", baseRole: "user", pages: {} }), "prism-home")).toBe(false);
    expect(pageAccessAllows(role({ key: "reviewers", baseRole: "user", pages: { "prism-home": true } }), "prism-home")).toBe(true);
    expect(pageAccessAllows(mgr({}), "prism-settings")).toBe(true); // people given prism_manage one by one keep the page; the capability still decides
    expect(pageAccessAllows(role({ key: "reviewers", baseRole: "manager", pages: {} }), "prism-settings")).toBe(false);
    expect(pageAccessAllows(mgr({}), "user-access")).toBe(false); // the other capability pages are unchanged: closed unless ticked
  });
  it("ticking an ordinary page grants nothing, and Admin's permissions come from its own role, not from ticks", async () => {
    const { rolePermissions } = await import("./catalog");
    expect(rolePermissions(mgr({ dora: true, risks: true, "data-health": true, activity: true }))).toEqual([]);
    expect(rolePermissions({ key: "admin", pages: { "user-access": true } })).toEqual([]);
  });
  it("hasDelegatedPermission recognises exactly the three administration permissions", async () => {
    const { hasDelegatedPermission } = await import("./catalog");
    for (const p of ["manage_users", "manage_roles", "manage_settings"]) expect(hasDelegatedPermission([p])).toBe(true);
    for (const p of ["access_performance", "run_backfill", "delivery_configure", "quality.view"]) expect(hasDelegatedPermission([p])).toBe(false);
    expect(hasDelegatedPermission([])).toBe(false);
  });
});

describe("the PRISM-only catalog", () => {
  const manager = { key: "manager", builtin: true, baseRole: "manager", pages: {} } as const;
  const guest = { key: "guest", builtin: false, baseRole: "user", pages: { activity: true } } as const;
  it("denies exactly the closed pages, and nothing for admin", () => {
    expect(deniedFeatureIds({ key: "admin", builtin: true, baseRole: "admin", pages: {} })).toEqual([]);
    expect(deniedFeatureIds(manager).sort()).toEqual(["auth", "branding", "general", "roles-access", "user-access"]);
  });
});

describe("the PRISM-only catalog", () => {
  const manager = { key: "manager", builtin: true, baseRole: "manager", pages: {} } as const;
  it("lists PRISM and Settings pages only, with unique ids", () => {
    const ids = PAGE_CATALOG.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["prism-home", "prism-settings", "user-access", "roles-access", "general", "branding", "auth"]));
    expect([...new Set(PAGE_CATALOG.map((p) => p.group))].sort()).toEqual(["PRISM", "Settings"]);
  });
  it("opens administration pages on an explicit tick only, and never restricts admin", () => {
    expect(pageAccessAllows(manager, "user-access")).toBe(false);
    expect(pageAccessAllows({ ...manager, pages: { "user-access": true } }, "user-access")).toBe(true);
    expect(deniedFeatureIds({ key: "admin", builtin: true, baseRole: "admin", pages: {} })).toEqual([]);
  });
  it("validates page maps: known ids and booleans only", () => {
    expect(validatePageMap({ "prism-home": true })).toEqual({ ok: true, pages: { "prism-home": true } });
    expect(validatePageMap({ dora: true }).ok).toBe(false);
    expect(validatePageMap({ "prism-home": "yes" }).ok).toBe(false);
  });
});
