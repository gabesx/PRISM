import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import { buildNav } from "@/lib/nav";
import {
  BUILTIN_ROLE_KEYS, CUSTOM_BASE_ROLES, PAGE_CATALOG, deniedPageIds as deniedFeatureIds, isKnownPageId, pageAccessAllows, pageIdsInBaseMenu, slugifyRoleKey,
  validateBaseRole, validatePageMap, validateRoleLabel, type RoleAccess,
} from "./catalog";

const role = (over: Partial<RoleAccess> & { key: string }): RoleAccess => ({ builtin: false, baseRole: "user", pages: {}, ...over });
const migration = readFileSync("prisma/migrations/20261215000000_roles_and_page_access/migration.sql", "utf8");
const seeded = (key: string) => [...migration.matchAll(new RegExp(`\\('${key}', '([a-z0-9-]+)', true\\)`, "g"))].map((m) => m[1]);

describe("page catalog", () => {
  it("has one entry per page, unique ids, every hide-able feature, and the four fixed pages", () => {
    const ids = PAGE_CATALOG.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of FEATURES) expect(ids, f.id).toContain(f.id);
    for (const id of ["team-performance", "general", "branding", "auth"]) expect(ids).toContain(id);
    expect(PAGE_CATALOG.filter((p) => p.adminOnly).map((p) => p.id).sort()).toEqual(["auth", "branding", "general"]);
  });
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
  it("a built-in role with no row is allowed (nothing changes for it); an explicit false denies", () => {
    const manager = role({ key: "manager", builtin: true, baseRole: "manager", pages: { dora: false } });
    expect(pageAccessAllows(manager, "sprint-analytics")).toBe(true);
    expect(pageAccessAllows(manager, "dora")).toBe(false);
  });
  it("a custom role with no row is DENIED (pages added later start closed); an explicit true allows", () => {
    const c = role({ key: "ops", pages: { "data-health": true } });
    expect(pageAccessAllows(c, "data-health")).toBe(true);
    expect(pageAccessAllows(c, "dora")).toBe(false);
    expect(pageAccessAllows(c, "roles-access")).toBe(false);
  });
  it("Team Performance is open by default for every role (custom included) and can be closed or reopened by an explicit row", () => {
    expect(pageAccessAllows(role({ key: "ops" }), "team-performance")).toBe(true);
    expect(pageAccessAllows(role({ key: "ops", pages: { "team-performance": false } }), "team-performance")).toBe(false);
    expect(pageAccessAllows(role({ key: "manager", builtin: true, baseRole: "manager", pages: { "team-performance": false } }), "team-performance")).toBe(false);
    expect(pageAccessAllows(role({ key: "admin", builtin: true, baseRole: "admin", pages: { "team-performance": false } }), "team-performance")).toBe(true);
    expect(deniedFeatureIds(role({ key: "ops", pages: { "team-performance": false } }))).toContain("team-performance");
  });
  it("deniedPageIds is empty for admin and lists exactly the closed pages otherwise", () => {
    expect(deniedFeatureIds(role({ key: "admin", builtin: true, baseRole: "admin" }))).toEqual([]);
    const CAP = ["auth", "branding", "general", "roles-access", "user-access"]; // closed by default for every role but Admin: they open on an explicit tick only
    expect(deniedFeatureIds(role({ key: "manager", builtin: true, baseRole: "manager", pages: { dora: false, risks: false } })).sort()).toEqual([...CAP, "dora", "risks"].sort());
    const none = deniedFeatureIds(role({ key: "ops", pages: { activity: true } }));
    expect(none).not.toContain("activity");
    expect(none.length).toBe(PAGE_CATALOG.length - 2); // every page except the one allowed and the default-open Team Performance
    expect(none).toContain("general"); // the administrator pages are part of it
    expect(deniedFeatureIds(role({ key: "manager", builtin: true, baseRole: "manager", pages: { general: true, "user-access": true } })).sort()).toEqual(["auth", "branding", "roles-access"]);
  });
});

describe("the seeded Leads and Guest roles", () => {
  it("Leads is manager-like: every feature that exists at seed time is allowed, so a Leads user sees exactly a manager's menu", () => {
    const rows = seeded("leads");
    const exceptNew = FEATURES.map((f) => f.id).filter((id) => id !== "roles-access" && id !== "prism-home" && id !== "prism-settings" && id !== "bug-budget" && id !== "people-groups" && id !== "tcms-settings" && id !== "api-contract" && id !== "regression-report" && id !== "workforce-analysis"); // added after the seed (a custom role is granted it in Roles & Access); PRISM is capability-gated and dark until switched on
    expect([...rows].sort()).toEqual([...exceptNew].sort());
    const leads = role({ key: "leads", baseRole: "manager", pages: Object.fromEntries(rows.map((id) => [id, true])) });
    // Bug Budget, the Regression Report and Workforce Analysis were added after the seed, so a custom role is granted them in Roles & Access (like Roles & Access and PRISM): they are left out of this comparison.
    const menu = (hidden: string[]) => buildNav("manager", false, hidden).map((g) => [g.id, g.items.map((i) => i.href).filter((href) => href !== "/bug-budget" && href !== "/qa/regression-report" && href !== "/performance/workforce-analysis")]);
    expect(menu(deniedFeatureIds(leads)).filter(([id]) => id !== "settings")).toEqual(menu([]).filter(([id]) => id !== "settings"));
    // Roles & Access is not granted to Leads, and a manager cannot reach it anyway (manage_users)
    expect(buildNav("manager", false, deniedFeatureIds(leads)).flatMap((g) => g.items.map((i) => i.href))).not.toContain("/settings/roles");
  });
  it("Guest is based on a plain user and starts with only the Activity log (plus Team Performance, open by default)", () => {
    expect(seeded("guest")).toEqual(["activity"]);
    const guest = role({ key: "guest", baseRole: "user", pages: { activity: true } });
    const hrefs = buildNav("user", false, deniedFeatureIds(guest)).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).toEqual(["/performance", "/settings/activity"]);
  });
  it("neither seeded role can be based on admin", () => {
    expect(migration).toMatch(/\('leads', 'Leads', 'manager', false\)/);
    expect(migration).toMatch(/\('guest', 'Guest', 'user', false\)/);
  });
});

describe("pageIdsInBaseMenu", () => {
  it("is what each base role reaches by its own capabilities", () => {
    const user = pageIdsInBaseMenu("user"), supervisor = pageIdsInBaseMenu("supervisor"), manager = pageIdsInBaseMenu("manager"), admin = pageIdsInBaseMenu("admin");
    expect(user).not.toContain("dora");
    expect(supervisor).toContain("dora");
    expect(supervisor).not.toContain("kpi-alerts");
    expect(manager).toContain("kpi-alerts");
    expect(manager).not.toContain("roles-access");
    for (const id of ["roles-access", "user-access", "delivery-sources", "general"]) expect(admin, id).toContain(id);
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
  it("page maps: known ids and booleans only; only Team Performance cannot be changed", () => {
    expect(validatePageMap({ dora: true, risks: false })).toEqual({ ok: true, pages: { dora: true, risks: false } });
    expect(validatePageMap({ nope: true })).toMatchObject({ ok: false });
    expect(validatePageMap({ dora: "yes" })).toMatchObject({ ok: false });
    expect(validatePageMap({ "team-performance": false })).toEqual({ ok: true, pages: { "team-performance": false } });
    expect(validatePageMap({ general: true, auth: false, branding: false })).toEqual({ ok: true, pages: { general: true, auth: false, branding: false } }); // administrator pages can be set
    for (const bad of [null, [], "x", 5]) expect(validatePageMap(bad)).toMatchObject({ ok: false });
    expect(isKnownPageId("dora")).toBe(true);
    expect(isKnownPageId("nope")).toBe(false);
  });
});

describe("administrator pages are enforceable for a role but never hide-able by an administrator", () => {
  it("a role-only page matches on its exact path, so denying General does not close every Settings page", async () => {
    const { isPathHidden, sanitizeHidden } = await import("@/lib/features");
    expect(isPathHidden("/settings", ["general"])).toBe(true);
    expect(isPathHidden("/settings/users", ["general"])).toBe(false);
    expect(isPathHidden("/settings/branding", ["branding"])).toBe(true);
    expect(isPathHidden("/settings/auth", ["auth"])).toBe(true);
    expect(isPathHidden("/settings", [])).toBe(false);
    expect(sanitizeHidden(["general", "branding", "auth", "dora"])).toEqual(["dora"]); // an administrator still cannot hide them (no lockout)
  });
  it("denying the administrator pages removes them from a role's menu", () => {
    const hrefs = (hidden: string[]) => buildNav("admin", true, hidden).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs(["general"])).not.toContain("/settings");
    expect(hrefs(["general"])).toContain("/settings/users");
    expect(hrefs(["auth", "branding"])).not.toContain("/settings/auth");
    expect(hrefs([])).toContain("/settings");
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
  it("the screen shows a PRISM box as ticked only when the permission is really granted (a built-in role is not ticked by default), and Admin always", async () => {
    const { displayedTick } = await import("./catalog");
    for (const id of ["prism-home", "prism-settings"]) {
      expect(displayedTick(mgr({}), id), id).toBe(false);
      expect(displayedTick(mgr({ [id]: true }), id), id).toBe(true);
      expect(displayedTick(mgr({ [id]: false }), id), id).toBe(false);
      expect(displayedTick(role({ key: "reviewers", baseRole: "user", pages: {} }), id), id).toBe(false);
      expect(displayedTick({ key: "admin", builtin: true, baseRole: "admin", pages: {} }, id), id).toBe(true);
    }
    expect(displayedTick(mgr({}), "dora")).toBe(true); // every other page: the page access itself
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
  it("a capability page is closed by default even for a built-in role, open on a tick, and Admin always opens it", () => {
    for (const id of ["user-access", "roles-access", "general", "branding", "auth"]) {
      expect(pageAccessAllows(mgr({}), id), id).toBe(false);
      expect(pageAccessAllows(mgr({ [id]: true }), id), id).toBe(true);
      expect(pageAccessAllows(role({ key: "admin", builtin: true, baseRole: "admin" }), id), id).toBe(true);
    }
    expect(pageAccessAllows(mgr({}), "dora")).toBe(true); // an ordinary page keeps the built-in default
  });
  it("hasDelegatedPermission recognises exactly the three administration permissions", async () => {
    const { hasDelegatedPermission } = await import("./catalog");
    for (const p of ["manage_users", "manage_roles", "manage_settings"]) expect(hasDelegatedPermission([p])).toBe(true);
    for (const p of ["access_performance", "run_backfill", "delivery_configure", "quality.view"]) expect(hasDelegatedPermission([p])).toBe(false);
    expect(hasDelegatedPermission([])).toBe(false);
  });
});
