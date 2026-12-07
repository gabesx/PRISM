import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CUSTOM_BASE_ROLES, PAGE_CATALOG, pageAccessAllows, pageIdsInBaseMenu, type BaseRole, type RoleAccess } from "@/lib/roles/catalog";
import type { RoleRowView, RolesPayload } from "@/lib/roles/payload";
import RolesAccessManager, { cellFor } from "./RolesAccessManager";

const role = (key: string, label: string, baseRole: BaseRole, builtin: boolean, pages: Record<string, boolean> = {}, userCount = 0): RoleRowView => {
  const access: RoleAccess = { key, builtin, baseRole, pages };
  return { key, label, baseRole, builtin, userCount, pages, effective: Object.fromEntries(PAGE_CATALOG.map((p) => [p.id, pageAccessAllows(access, p.id)])) };
};
const payload = (): RolesPayload => ({
  roles: [role("admin", "Admin", "admin", true), role("manager", "Manager", "manager", true, { dora: false }), role("supervisor", "Supervisor", "supervisor", true), role("user", "User", "user", true),
    role("leads", "Leads", "manager", false, { dora: true, "data-health": true }, 2), role("guest", "Guest", "user", false, { activity: true }, 0)],
  pages: PAGE_CATALOG,
  baseMenus: Object.fromEntries((["admin", "manager", "supervisor", "user"] as const).map((b) => [b, pageIdsInBaseMenu(b)])),
  customBases: CUSTOM_BASE_ROLES,
});
const roleOf = (d: RolesPayload, key: string) => d.roles.find((r) => r.key === key)!;

describe("cellFor: what each box shows and whether it can change", () => {
  const d = payload();
  it("Admin: everything, never editable", () => {
    for (const p of PAGE_CATALOG) expect(cellFor(d, roleOf(d, "admin"), p.id, false)).toMatchObject({ checked: true, editable: false });
  });
  it("the PRISM Pull Request List is a capability box: no 'No effect yet' for any role, and the note says what ticking does (and that repositories are still granted per person)", () => {
    for (const k of ["manager", "supervisor", "user", "leads", "guest"]) {
      const c = cellFor(d, roleOf(d, k), "prism-home", false);
      expect(c, k).toMatchObject({ editable: true, noEffect: false });
      expect(c.note, k).toContain("open PRISM");
      expect(c.note, k).not.toContain("No effect");
    }
  });
  it("PRISM Integration is a capability box for EVERY role, a User-based one included: no 'No effect yet', and the note says what it grants", () => {
    for (const k of ["manager", "supervisor", "user", "leads", "guest"]) {
      const c = cellFor(d, roleOf(d, k), "prism-settings", false);
      expect(c, k).toMatchObject({ editable: true, noEffect: false });
      expect(c.note, k).toContain("administer PRISM");
    }
  });
  it("Team Performance can be ticked or unticked for every role other than Admin", () => {
    for (const k of ["manager", "supervisor", "user", "leads", "guest"]) {
      expect(cellFor(d, roleOf(d, k), "team-performance", false)).toMatchObject({ checked: false, editable: true, noEffect: false });
      expect(cellFor(d, roleOf(d, k), "team-performance", true)).toMatchObject({ checked: true, editable: true });
    }
    expect(cellFor(d, roleOf(d, "admin"), "team-performance", false)).toMatchObject({ checked: true, editable: false });
  });
  it("every other box is clickable, including administrator pages and pages the base role cannot open", () => {
    for (const k of ["manager", "supervisor", "user", "leads", "guest"]) {
      for (const p of PAGE_CATALOG) expect(cellFor(d, roleOf(d, k), p.id, true).editable, `${k}:${p.id}`).toBe(true);
    }
    expect(cellFor(d, roleOf(d, "guest"), "general", true)).toMatchObject({ checked: true, editable: true });
  });
  it("a page the base role cannot open is clickable but marked as having no effect yet, with the reason", () => {
    const c = cellFor(d, roleOf(d, "guest"), "dora", true); // guest is based on user: no Delivery
    expect(c).toMatchObject({ checked: true, editable: true, noEffect: true });
    expect(c.note).toMatch(/^No effect yet: the user base role cannot open this page/);
    expect(cellFor(d, roleOf(d, "leads"), "roles-access", false)).toMatchObject({ editable: true, noEffect: false }); // a capability page: the tick itself grants Roles & Access
    expect(cellFor(d, roleOf(d, "leads"), "sprint-analytics", true).noEffect).toBe(false); // a manager can: it takes effect
    expect(cellFor(d, roleOf(d, "leads"), "sprint-analytics", true).note).toBeNull();
  });
  it("otherwise the box is editable and shows the draft value", () => {
    expect(cellFor(d, roleOf(d, "leads"), "dora", true)).toMatchObject({ checked: true, editable: true });
    expect(cellFor(d, roleOf(d, "leads"), "dora", false)).toMatchObject({ checked: false, editable: true });
    expect(cellFor(d, roleOf(d, "manager"), "dora", false)).toMatchObject({ checked: false, editable: true });
  });
});

describe("RolesAccessManager markup", () => {
  const html = renderToStaticMarkup(<RolesAccessManager initial={payload()} />);
  it("has the page heading that matches the Settings menu label, and explains the limits", () => {
    expect(html).toContain("<h1");
    expect(html).toMatch(/Roles &amp; Access<\/h1>/);
    expect(html).toContain("decides which");
    expect(html).toContain("Admin always has access to everything");
  });
  it("lists every role, marks built-in and custom ones, and shows account counts", () => {
    for (const label of ["Admin", "Manager", "Supervisor", "User", "Leads", "Guest"]) expect(html).toContain(label);
    expect(html).toContain("Custom, based on manager");
    expect(html).toContain("Custom, based on user");
    expect(html).toContain("2 accounts");
    expect(html).toContain("0 accounts");
  });
  it("offers Edit and Delete only for custom roles, and disables Delete while accounts hold the role", () => {
    expect((html.match(/>Edit</g) ?? []).length).toBe(2);
    expect((html.match(/>Delete</g) ?? []).length).toBe(2);
    expect(html).toContain("Move its accounts to another role first");
  });
  it("has a create form based on manager, supervisor or user only (never admin), able to copy a role", () => {
    expect(html).toContain("New role name");
    const create = html.slice(html.indexOf("New role name"));
    expect(create).toContain('value="supervisor"');
    expect(create).not.toContain('value="admin"');
    expect(create).toContain("Copy Manager");
    expect(create).not.toContain("Copy Admin");
  });
  it("renders the matrix with a labelled checkbox per role and page, grouped by menu", () => {
    for (const g of ["Performance", "Planning", "Delivery", "Quality", "PRISM", "Settings"]) expect(html).toContain(g);
    expect(html).toContain('aria-label="Leads: DORA Metrics"');
    expect(html).toContain('aria-label="Guest: Activity log"');
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(6 * PAGE_CATALOG.length);
  });
  it("reflects each role's stored access: Leads allowed DORA and Data Health, Guest only Activity log, Manager denied DORA", () => {
    // the whole <input ...> tag that carries this label, whatever order React prints its attributes in
    const box = (aria: string) => (html.match(new RegExp(`<input[^>]*aria-label="${aria}"[^>]*>`)) ?? [""])[0];
    expect(box("Leads: DORA Metrics")).toContain('checked=""');
    expect(box("Manager: DORA Metrics")).not.toContain('checked=""');
    expect(box("Guest: Activity log")).toContain('checked=""');
    expect(box("Guest: Risks")).not.toContain('checked=""');
    expect(box("Admin: General")).toContain('checked=""');
    expect(box("Admin: General")).toContain('disabled=""');
  });
  it("only Admin's boxes are disabled; every other box can be clicked", () => {
    const tags = [...html.matchAll(/<input[^>]*aria-label="([^"]+)"[^>]*>/g)].map((m) => ({ label: m[1], disabled: m[0].includes('disabled=""') }));
    const disabled = tags.filter((t) => t.disabled).map((t) => t.label);
    expect(disabled.length).toBe(PAGE_CATALOG.length); // all of Admin's and nothing else
    for (const l of disabled) expect(l.startsWith("Admin:"), l).toBe(true);
    expect(tags.find((t) => t.label === "Guest: DORA Metrics")?.disabled).toBe(false);
    expect(tags.find((t) => t.label === "Manager: General")?.disabled).toBe(false);
  });
  it("marks the boxes that have no effect yet with an amber dot and explains it", () => {
    expect(html).toContain('aria-label="No effect yet"');
    expect(html).toContain("amber dot");
    expect(html).toContain("No effect yet: the user base role cannot open this page");
  });
  it("starts with nothing to save", () => {
    expect(html).toContain("No changes");
  });
});

describe("capability pages", () => {
  it("are editable, never flagged as no-effect, and say what ticking grants", async () => {
    const { cellFor } = await import("./RolesAccessManager");
    const data = { roles: [], baseMenus: { manager: [] }, customBases: [], pages: [{ id: "user-access", label: "User Management", hint: "", group: "Settings", path: "/settings/users", grants: ["manage_users"] }] } as never;
    const c = cellFor(data, { key: "leads", label: "Leads", baseRole: "manager", builtin: false, userCount: 0, pages: {}, effective: {} } as never, "user-access", true);
    expect(c).toMatchObject({ checked: true, editable: true, noEffect: false });
    expect(c.note).toContain("add and manage accounts");
  });
});
