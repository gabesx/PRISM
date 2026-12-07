import { describe, expect, it } from "vitest";
import { ACCOUNT_HREF, SETTINGS_SECTIONS, buildNav, groupSettingsItems, resolveActiveGroup, settingsSectionFor } from "@/lib/nav";

describe("buildNav", () => {
  it("lists the four Quality pages (for roles that see Delivery), then Test Report Completion, Regression Report, Defect Tracker, Bug Budget and Rituals under Quality for every role", () => {
    for (const role of ["admin", "manager", "supervisor", "user"]) {
      const qa = buildNav(role, false).find((g) => g.id === "quality");
      const quality = ["/performance/quality/overview", "/performance/quality/coverage", "/performance/quality/defects", "/performance/quality/release"];
      expect(qa?.items.map((i) => i.href), role).toEqual([...(role === "user" ? [] : quality), "/qa/test-report-completion", "/qa/regression-report", "/qa/tracker", "/bug-budget", "/qa/rituals"]);
    }
    expect(resolveActiveGroup("/performance/quality/overview")).toBe("quality");
    expect(resolveActiveGroup("/qa/tracker")).toBe("quality");
  });

  it("shows Team Roster (roster + GitHub mapping merged) to user managers", () => {
    const settings = buildNav("admin", true).find((group) => group.id === "settings");

    expect(settings?.items).toContainEqual({
      label: "Team Roster",
      href: "/settings/squad",
      hint: "Squad membership & GitHub links",
    });
    expect(settings?.items.some((item) => item.href === "/settings/github-roster")).toBe(false);
  });

  it("shows one Workload Analysis item (form + overview tabs) under Performance to every role", () => {
    const analysis = { label: "Workload Analysis", href: "/performance/workload-analysis", hint: "Person form, team overview & leave" };
    const engineering = (role: string) => buildNav(role, false).find((g) => g.id === "performance");
    // Open to anyone with performance access; the person list is what their visibility scope limits.
    for (const role of ["admin", "manager", "supervisor", "user"]) {
      expect(engineering(role)?.items).toContainEqual(analysis);
      expect(engineering(role)?.items.some((i) => i.href.includes("workload-analysis/overview"))).toBe(false);
    }
    expect(resolveActiveGroup(analysis.href)).toBe("performance");
  });

  it("labels the activity page Activity log for admins and My activity for everyone else", () => {
    const settings = (role: string, canManageUsers: boolean) => buildNav(role, canManageUsers).find((g) => g.id === "settings")?.items;
    expect(settings("admin", true)).toContainEqual({ label: "Activity log", href: "/settings/activity", hint: "Everyone's pages & time on page" });
    for (const role of ["manager", "supervisor", "user"]) {
      expect(settings(role, false)).toContainEqual({ label: "My activity", href: "/settings/activity", hint: "Pages you opened & time on page" });
    }
    expect(settings("admin", true)?.some((i) => i.label === "My activity")).toBe(false);
    expect(resolveActiveGroup("/settings/activity")).toBe("settings");
  });

  it("shows the Workload Analysis template settings to user managers only", () => {
    const href = "/settings/workload-analysis";
    const settings = (admin: boolean) => buildNav(admin ? "admin" : "manager", admin).find((g) => g.id === "settings");
    expect(settings(true)?.items.some((i) => i.href === href)).toBe(true);
    expect(settings(false)?.items.some((i) => i.href === href)).toBe(false);
  });

  it("shows User Management (users + visibility merged) to user managers", () => {
    const settings = buildNav("admin", true).find((group) => group.id === "settings");

    expect(settings?.items).toContainEqual({
      label: "User Management",
      href: "/settings/users",
      hint: "Accounts, roles & visibility",
    });
    expect(settings?.items.some((item) => item.href === "/settings/performance-visibility")).toBe(
      false
    );
  });

  it("shows General settings to admins only", () => {
    const general = (role: string, canManageUsers: boolean) =>
      buildNav(role, canManageUsers).find((g) => g.id === "settings")?.items.some((i) => i.href === "/settings");
    expect(general("admin", true)).toBe(true);
    for (const role of ["manager", "supervisor", "user"]) {
      expect(general(role, false)).toBe(false);
      expect(general(role, true)).toBe(false);
    }
  });

  it("shows On leave to managers who cannot manage the roster", () => {
    const settings = buildNav("manager", false).find((group) => group.id === "settings");

    expect(settings?.items).toContainEqual({
      label: "On leave",
      href: "/settings/squad?tab=leave",
      hint: "Record when people on your team are away",
    });
    expect(settings?.items.some((item) => item.href === "/settings/squad")).toBe(false);
  });

  it("shows People Groups to administrators and managers, not to supervisors or plain users", () => {
    const has = (role: string, admin: boolean) => !!buildNav(role, admin).find((g) => g.id === "settings")?.items.some((i) => i.href === "/settings/people-groups");
    expect(has("admin", true)).toBe(true);
    expect(has("manager", false)).toBe(true);
    expect(has("supervisor", false)).toBe(false);
    expect(has("user", false)).toBe(false);
  });

  it("does not show On leave to supervisors", () => {
    const settings = buildNav("supervisor", false).find((group) => group.id === "settings");
    expect(settings?.items.some((item) => item.href === "/settings/squad?tab=leave")).toBe(false);
  });

  it("no longer lists a standalone People item", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "performance");

    expect(engineering?.items.some((item) => item.href === "/performance/people")).toBe(false);
  });

  it("no longer lists a standalone Events item", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "performance");

    expect(engineering?.items.some((item) => item.href === "/performance/events")).toBe(false);
  });

  it("shows a QA Rituals item to all roles that can open the app", () => {
    for (const role of ["admin", "manager", "supervisor", "user"] as const) {
      const qa = buildNav(role, true).find((group) => group.id === "quality");
      expect(qa?.label).toBe("Quality");
      expect(qa?.items).toContainEqual({
        label: "Rituals",
        href: "/qa/rituals",
        hint: "TE/QA stage time and bugs per epic",
      });
    }
  });

  it("shows Test Report Completion under Quality to every role", () => {
    const item = {
      label: "Test Report Completion",
      href: "/qa/test-report-completion",
      hint: "Per-release test completion report",
    };
    for (const role of ["admin", "manager", "supervisor", "user"] as const) {
      expect(buildNav(role, true).find((group) => group.id === "quality")?.items, role).toContainEqual(item);
    }
  });

  it("keeps Quality as its own top-level group", () => {
    expect(buildNav("user", false).some((group) => group.id === "quality")).toBe(true);
  });

  it("does not put Rituals under Performance", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "performance");
    expect(engineering?.items.some((item) => item.href === "/qa/rituals")).toBe(false);
  });
});

describe("resolveActiveGroup", () => {
  it("marks /qa paths as the Quality group", () => {
    expect(resolveActiveGroup("/qa/rituals")).toBe("quality");
    expect(resolveActiveGroup("/settings")).toBe("settings");
  });
});

describe("Settings grouping", () => {
  const settings = (role: string, canManageUsers: boolean, hidden: string[] = []) =>
    buildNav(role, canManageUsers, hidden).find((g) => g.id === "settings")?.items ?? [];
  const grouped = (role: string, canManageUsers: boolean, hidden: string[] = []) =>
    groupSettingsItems(settings(role, canManageUsers, hidden)).map((g) => [g.section, g.items.map((i) => i.label)]);

  it("an admin sees Application, Data & Sources, Security & Access and Workspace, in that order, with every page once", () => {
    expect(grouped("admin", true)).toEqual([
      ["Application", ["General", "Branding & Appearance"]],
      ["Data & Sources", ["Team Roster", "KPI Alerts", "Data Health", "Delivery Sources", "Quality Sources", "Test Case Management Integration"]],
      ["Security & Access", ["Authentication & SSO", "User Management", "Roles & Access", "API Contract", "Activity log"]],
      ["Workspace", ["Workload Configuration", "People Groups"]],
    ]);
    const hrefs = settings("admin", true).map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(groupSettingsItems(settings("admin", true)).flatMap((g) => g.items)).toHaveLength(hrefs.length);
  });

  it("keeps each role's existing pages, only grouped; Data Health is the one addition, for admins and managers", () => {
    // "On leave" shares the /settings/squad URL with Team Roster, so it sits in the same section (leave records feed Capacity).
    expect(grouped("manager", false)).toEqual([
      ["Data & Sources", ["On leave", "KPI Alerts", "Data Health"]],
      ["Security & Access", ["My activity"]],
      ["Workspace", ["People Groups"]], // a manager groups the accounts of the people they can see
    ]);
    for (const role of ["supervisor", "user"]) expect(grouped(role, false)).toEqual([["Security & Access", ["My activity"]]]);
  });

  it("the header still lands on the first page the role could always reach", () => {
    expect(settings("admin", true)[0].href).toBe("/settings");
    expect(settings("manager", false)[0].href).toBe("/settings/squad?tab=leave");
    expect(settings("supervisor", false)[0].href).toBe("/settings/activity");
  });

  it("a hidden page leaves its group, and an emptied group disappears", () => {
    expect(grouped("admin", true, ["workload-template", "people-groups"]).map(([s]) => s)).toEqual(["Application", "Data & Sources", "Security & Access"]);
    expect(grouped("admin", true, ["team-roster", "kpi-alert-settings", "data-health", "delivery-sources", "quality-sources", "tcms-settings"]).map(([s]) => s)).toEqual(["Application", "Security & Access", "Workspace"]);
  });

  it("every Settings page maps to a section explicitly (no silent fallback), and the sections are the agreed four", () => {
    expect(SETTINGS_SECTIONS).toEqual(["Application", "Data & Sources", "Security & Access", "Workspace"]);
    const everything = [...settings("admin", true), ...settings("manager", false)];
    for (const it of everything) {
      expect(["/settings", "/settings/branding", "/settings/alerts", "/settings/data-health", "/settings/auth", "/settings/users", "/settings/activity", "/settings/squad", "/settings/workload-analysis", "/settings/people-groups", "/settings/tcms", "/performance/delivery/sources", "/performance/quality/sources", "/settings/roles", "/settings/api-contract"]).toContain(it.href.split("?")[0]);
    }
    expect(settingsSectionFor("/settings/squad?tab=leave")).toBe("Data & Sources");
    expect(settingsSectionFor("/performance/delivery/sources")).toBe("Data & Sources");
    expect(settingsSectionFor("/performance/quality/sources")).toBe("Data & Sources");
    expect(settingsSectionFor("/settings/workload-analysis")).toBe("Workspace");
    expect(settingsSectionFor("/settings/auth")).toBe("Security & Access");
  });

  it("keeps My account out of the Settings navigation (it is in the profile menu) and off the Settings header highlight", () => {
    for (const [role, canManage] of [["admin", true], ["manager", false], ["supervisor", false], ["user", false]] as const) {
      expect(settings(role, canManage).some((i) => i.href === ACCOUNT_HREF), role).toBe(false);
    }
    expect(ACCOUNT_HREF).toBe("/settings/account");
    expect(resolveActiveGroup(ACCOUNT_HREF)).toBeUndefined();
  });

  it("links only to pages that exist: no unfinished Legal, audit or integration routes yet", () => {
    const labels = settings("admin", true).map((i) => i.label.toLowerCase()).join("|");
    for (const planned of ["legal", "audit log", "integrations"]) expect(labels).not.toContain(planned);
  });
});

describe("buildNav: Test Report Completion link", () => {
  const link = (role: string) => buildNav(role, false).find((g) => g.id === "quality")?.items.some((i) => i.href === "/qa/test-report-completion");

  it("is there for every role, like Rituals", () => {
    for (const role of ["admin", "manager", "supervisor", "user"]) expect(link(role), role).toBe(true);
  });
});

describe("Data Health access", () => {
  const has = (role: string, canManage: boolean) => buildNav(role, canManage).find((g) => g.id === "settings")?.items.some((i) => i.href === "/settings/data-health");
  it("is listed for admins and managers only", () => {
    expect(has("admin", true)).toBe(true);
    expect(has("manager", false)).toBe(true);
    expect(has("supervisor", false)).toBe(false);
    expect(has("user", false)).toBe(false);
  });
  it("can be hidden like any other optional page", () => {
    expect(buildNav("admin", true, ["data-health"]).find((g) => g.id === "settings")?.items.some((i) => i.href === "/settings/data-health")).toBe(false);
  });
  it("never moves the header's Settings link for a manager", () => {
    expect(buildNav("manager", false).find((g) => g.id === "settings")?.items[0].href).toBe("/settings/squad?tab=leave");
  });
});

describe("KPI alerts access", () => {
  const items = (role: string, group: string) => buildNav(role, role === "admin").find((g) => g.id === group)?.items.map((i) => i.href) ?? [];
  it("Alerts and KPI Alerts settings are listed for admins and managers only", () => {
    for (const role of ["admin", "manager"]) {
      expect(items(role, "performance")).toContain("/performance/alerts");
      expect(items(role, "settings")).toContain("/settings/alerts");
    }
    for (const role of ["supervisor", "user"]) {
      expect(items(role, "performance")).not.toContain("/performance/alerts");
      expect(items(role, "settings")).not.toContain("/settings/alerts");
    }
  });
  it("can be hidden like other optional pages", () => {
    expect(buildNav("admin", true, ["kpi-alerts"]).find((g) => g.id === "performance")?.items.some((i) => i.href === "/performance/alerts")).toBe(false);
    expect(buildNav("admin", true, ["kpi-alert-settings"]).find((g) => g.id === "settings")?.items.some((i) => i.href === "/settings/alerts")).toBe(false);
  });
  it("does not move the Settings header link", () => {
    expect(buildNav("manager", false).find((g) => g.id === "settings")?.items[0].href).toBe("/settings/squad?tab=leave");
  });
});

describe("Menu layout: Performance, Planning, Delivery, Quality, Settings", () => {
  const menu = (role: string, id: string, hidden: string[] = []) => buildNav(role, role === "admin", hidden).find((g) => g.id === id);
  const hrefs = (role: string, id: string) => menu(role, id)?.items.map((i) => i.href);
  const PLANNING = ["/performance/sprints", "/performance/releases", "/performance/capacity", "/performance/forecast", "/performance/workload", "/performance/workforce-analysis", "/performance/risks"];
  const DELIVERY = ["/performance/delivery/overview", "/performance/delivery/dora", "/performance/delivery/prs", "/performance/delivery/ci", "/performance/delivery/reliability", "/performance/github-dashboard"];
  const QUALITY_NEW = ["/performance/quality/overview", "/performance/quality/coverage", "/performance/quality/defects", "/performance/quality/release"];

  it("has the five menus in this order for an admin", () => {
    expect(buildNav("admin", true).map((g) => [g.id, g.label])).toEqual([["performance", "Performance"], ["planning", "Planning"], ["delivery", "Delivery"], ["quality", "Quality"], ["settings", "Settings"]]);
  });
  it("Performance holds Team Performance, Workload Analysis, Leaderboard, Trends and Alerts", () => {
    expect(hrefs("admin", "performance")).toEqual(["/performance", "/performance/workload-analysis", "/leaderboard", "/performance/trends", "/performance/alerts"]);
  });
  it("Planning and Delivery hold exactly their pages, in order, for admins and managers", () => {
    for (const role of ["admin", "manager"]) {
      expect(hrefs(role, "planning"), role).toEqual(PLANNING);
      expect(hrefs(role, "delivery"), role).toEqual(DELIVERY);
    }
    expect(menu("admin", "planning")?.items.map((i) => i.label)).toEqual(["Sprints", "Releases", "Capacity", "Forecast", "Squad Workload", "Workforce Analysis", "Risks"]);
    expect(menu("admin", "delivery")?.items.map((i) => i.label)).toEqual(["Delivery Overview", "DORA Metrics", "PR & Review Flow", "CI/CD Health", "Reliability", "Git Dashboard"]);
  });
  it("Delivery Sources and Quality Sources are administrators-only items in Settings > Data & Sources, not in the Delivery or Quality menus; hiding the feature removes each", () => {
    const settingsHrefs = (role: string, hidden: string[] = []) => (menu(role, "settings", hidden)?.items ?? []).map((i) => i.href);
    for (const href of ["/performance/delivery/sources", "/performance/quality/sources"]) {
      expect(settingsHrefs("admin")).toContain(href);
      for (const role of ["manager", "supervisor", "user"]) expect(settingsHrefs(role), role).not.toContain(href);
      expect(hrefs("admin", "delivery") ?? []).not.toContain(href);
      expect(hrefs("admin", "quality") ?? []).not.toContain(href);
    }
    expect(settingsHrefs("admin", ["delivery-sources"])).not.toContain("/performance/delivery/sources");
    expect(settingsHrefs("admin", ["delivery-sources"])).toContain("/performance/quality/sources");
    expect(settingsHrefs("admin", ["quality-sources"])).not.toContain("/performance/quality/sources");
  });
  it("those two pages light up the Settings menu, while the rest of /performance/delivery and /performance/quality stay in their own menus", () => {
    expect(resolveActiveGroup("/performance/delivery/sources")).toBe("settings");
    expect(resolveActiveGroup("/performance/quality/sources")).toBe("settings");
    expect(resolveActiveGroup("/performance/delivery/overview")).toBe("delivery");
    expect(resolveActiveGroup("/performance/quality/overview")).toBe("quality");
  });
  it("the old 'Engineering' and 'QA' menus and the old 'Dashboard' label are gone", () => {
    for (const role of ["admin", "manager", "supervisor", "user"]) {
      const groups = buildNav(role, role === "admin");
      expect(groups.some((g) => g.id === "engineering" || g.id === "qa" || g.label === "Engineering" || g.label === "QA"), role).toBe(false);
      expect(groups.flatMap((g) => g.items).some((i) => i.label === "Dashboard"), role).toBe(false);
    }
  });
  it("keeps every page's existing access rule: supervisors get no Alerts; plain users get only Performance, Quality (QA pages) and Settings", () => {
    expect(hrefs("supervisor", "performance")).not.toContain("/performance/alerts");
    expect(hrefs("supervisor", "planning")).toEqual(PLANNING);
    expect(buildNav("user", false).map((g) => g.id)).toEqual(["performance", "quality", "settings"]);
    expect(hrefs("user", "performance")).toEqual(["/performance", "/performance/workload-analysis"]);
    expect(hrefs("user", "quality")).toEqual(["/qa/test-report-completion", "/qa/regression-report", "/qa/tracker", "/bug-budget", "/qa/rituals"]);
  });
  it("every page appears exactly once across all menus, and nothing was lost or added", () => {
    const all = buildNav("admin", true).flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(all).size).toBe(all.length);
    const expected = ["/performance", "/performance/workload-analysis", "/leaderboard", "/performance/trends", "/performance/alerts", ...PLANNING, ...DELIVERY, "/performance/delivery/sources", ...QUALITY_NEW, "/qa/test-report-completion", "/qa/regression-report", "/qa/tracker", "/bug-budget", "/qa/rituals"];
    for (const h of expected) expect(all.filter((x) => x === h), h).toHaveLength(1);
  });
  it("hiding a feature in Settings still removes its page, and a menu left empty disappears", () => {
    for (const [feature, id, href] of [["sprint-analytics", "planning", "/performance/sprints"], ["delivery-overview", "delivery", "/performance/delivery/overview"], ["github-dashboard", "delivery", "/performance/github-dashboard"], ["kpi-alerts", "performance", "/performance/alerts"], ["quality-overview", "quality", "/performance/quality/overview"]]) {
      expect(menu("admin", id, [feature])?.items.some((i) => i.href === href), feature).toBe(false);
    }
  });
  it("resolves the active menu on a path boundary", () => {
    for (const p of PLANNING) expect(resolveActiveGroup(p), p).toBe("planning");
    for (const p of DELIVERY) expect(resolveActiveGroup(p), p).toBe("delivery");
    for (const p of QUALITY_NEW) expect(resolveActiveGroup(p), p).toBe("quality");
    expect(resolveActiveGroup("/performance/workload/anything")).toBe("planning");
    expect(resolveActiveGroup("/performance/workload-analysis")).toBe("performance");
    expect(resolveActiveGroup("/performance/workload-analysis/overview")).toBe("performance");
    for (const p of ["/performance", "/performance/trends", "/performance/alerts", "/performance/people/42", "/leaderboard", "/users/5/performance"]) expect(resolveActiveGroup(p), p).toBe("performance");
    expect(resolveActiveGroup("/qa/rituals")).toBe("quality");
    expect(resolveActiveGroup("/settings/users")).toBe("settings");
    expect(resolveActiveGroup("/settings/account")).toBeUndefined();
  });
});

describe("delegated settings pages", () => {
  const items = (role: string, canUsers: boolean, caps: { manageRoles?: boolean; manageSettings?: boolean }) =>
    buildNav(role, canUsers, [], caps).find((g) => g.id === "settings")?.items.map((i) => i.href) ?? [];
  it("shows General, Branding and Authentication to a non-admin only with manage_settings", () => {
    expect(items("manager", false, { manageSettings: true })).toEqual(expect.arrayContaining(["/settings", "/settings/branding", "/settings/auth"]));
    expect(items("manager", false, {})).not.toContain("/settings/auth");
  });
  it("shows Roles & Access with manage_roles alone, and hides it from user managers without it", () => {
    expect(items("manager", false, { manageRoles: true })).toContain("/settings/roles");
    expect(items("manager", true, { manageRoles: false })).not.toContain("/settings/roles");
    expect(items("manager", true, { manageRoles: false })).toContain("/settings/users");
  });
});

describe("PRISM menus", () => {
  it("buildNav adds PRISM entries only for the capability that earns them, and nothing else changes", async () => {
    const { buildNav } = await import("./nav");
    const ids = (caps: Parameters<typeof buildNav>[3]) => buildNav("admin", true, [], caps).map((g) => g.id);
    expect(ids({})).not.toContain("prism");
    expect(ids({ prismAccess: true })).toContain("prism");
    const settings = (caps: Parameters<typeof buildNav>[3]) => buildNav("admin", true, [], caps).find((g) => g.id === "settings")!.items.map((i) => i.href);
    expect(settings({})).not.toContain("/settings/prism");
    expect(settings({ prismManage: true })).toContain("/settings/prism");
    // everything that was there before is still there
    expect(ids({ prismAccess: true, prismManage: true }).filter((id) => id !== "prism")).toEqual(ids({}));
  });
  it("a hidden PRISM page leaves the menus (dark until switched on)", async () => {
    const { buildNav } = await import("./nav");
    const all = buildNav("admin", true, ["prism-home", "prism-settings"], { prismAccess: true, prismManage: true });
    expect(all.map((g) => g.id)).not.toContain("prism");
    expect(all.find((g) => g.id === "settings")!.items.map((i) => i.href)).not.toContain("/settings/prism");
  });
  it("buildPrismNav never contains a performance page", async () => {
    const { buildPrismNav } = await import("./nav");
    for (const canOpenSettings of [false, true]) {
      const hrefs = buildPrismNav({ canOpenSettings }).flatMap((g) => g.items.map((i) => i.href));
      expect(hrefs.every((h) => h.startsWith("/prism") || h === "/settings/prism")).toBe(true);
    }
    expect(buildPrismNav({ canOpenSettings: false }).map((g) => g.id)).toEqual(["prism"]);
  });
  it("the PRISM dropdown (global and PRISM-only) has the Pull Request List and GitHub Docs", async () => {
    const { buildPrismNav } = await import("./nav");
    expect(buildPrismNav({ canOpenSettings: false })[0].items.map((i) => i.href)).toEqual(["/prism", "/prism/docs"]);
    expect(buildNav("admin", true, [], { prismAccess: true }).find((g) => g.id === "prism")!.items.map((i) => i.href)).toEqual(["/prism", "/prism/docs"]);
  });
  it("PRISM Integration sits in Settings > Security & Access", async () => {
    const { settingsSectionFor } = await import("./nav");
    expect(settingsSectionFor("/settings/prism")).toBe("Security & Access");
  });
});

describe("firstNavHref", () => {
  it("is the first page left in the menu once Team Performance is denied, and null for an empty menu", async () => {
    const { buildNav, firstNavHref } = await import("./nav");
    expect(firstNavHref(buildNav("manager", false))).toBe("/performance");
    const href = firstNavHref(buildNav("manager", false, ["team-performance"]));
    expect(href).not.toBe("/performance");
    expect(href).toMatch(/^\//);
    expect(firstNavHref([])).toBeNull();
  });
});
