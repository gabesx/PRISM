import { describe, expect, it } from "vitest";
import { FEATURES, isPathHidden, sanitizeHidden, FEATURE_GROUPS } from "@/lib/features";
import { buildNav, groupSettingsItems } from "@/lib/nav";

describe("sanitizeHidden", () => {
  it("keeps known ids once and drops everything else", () => {
    expect(sanitizeHidden(["trends", "trends", "nope", 3, null])).toEqual(["trends"]);
    expect(sanitizeHidden("trends")).toEqual([]);
    expect(sanitizeHidden(undefined)).toEqual([]);
  });
});

describe("isPathHidden", () => {
  it("matches the feature's page and anything under it, not look-alike paths", () => {
    expect(isPathHidden("/performance/workload", ["workload"])).toBe(true);
    expect(isPathHidden("/performance/workload/x", ["workload"])).toBe(true);
    expect(isPathHidden("/performance/workload-analysis", ["workload"])).toBe(false);
    expect(isPathHidden("/settings/squad?tab=leave", ["team-roster"])).toBe(true);
    expect(isPathHidden("/performance/workload-analysis/overview", ["workload-analysis"])).toBe(true);
  });
  it("hides nothing by default", () => {
    expect(isPathHidden("/performance/trends", [])).toBe(false);
  });
  it("never covers the pages that must stay reachable", () => {
    const all = FEATURES.map((f) => f.id);
    for (const path of ["/performance", "/settings", "/settings/account"]) expect(isPathHidden(path, all)).toBe(false);
  });
});

describe("buildNav with hidden features", () => {
  const hrefs = (role: string, hidden: string[], group: string) =>
    buildNav(role, true, hidden).find((g) => g.id === group)?.items.map((i) => i.href);

  it("drops hidden items from their menu", () => {
    expect(hrefs("admin", [], "performance")).toContain("/performance/trends");
    expect(hrefs("admin", ["trends"], "performance")).not.toContain("/performance/trends");
    expect(hrefs("admin", ["activity"], "settings")).not.toContain("/settings/activity");
  });
  it("drops a menu left with nothing", () => {
    expect(buildNav("admin", true, FEATURES.filter((f) => f.group === "Quality").map((f) => f.id)).some((g) => g.id === "quality")).toBe(false);
  });
  it("keeps General, Branding & Appearance and Authentication & SSO whatever is hidden (My account is in the profile menu, outside this list)", () => {
    const settings = buildNav("admin", true, FEATURES.map((f) => f.id)).find((g) => g.id === "settings")?.items.map((i) => i.href);
    expect(settings).toEqual(["/settings", "/settings/branding", "/settings/auth"]);
  });
});

describe("hidden-pages list order", () => {
  const MENU_OF: Record<string, string> = { Performance: "performance", Planning: "planning", Delivery: "delivery", Quality: "quality", PRISM: "prism" };
  // An administrator who can see PRISM: its menu entries are capability-gated, so they only appear when the capabilities are passed.
  const PRISM_CAPS = { prismAccess: true, prismManage: true };
  it("lists each section's pages in the same order as the menu (Settings: as the Settings sidebar groups them)", () => {
    const groups = buildNav("admin", true, [], PRISM_CAPS);
    const featurePaths = new Set(FEATURES.map((f) => f.path));
    for (const [section, id] of Object.entries(MENU_OF)) {
      const menu = (groups.find((g) => g.id === id)?.items ?? []).map((i) => i.href).filter((h) => featurePaths.has(h));
      expect(FEATURES.filter((f) => f.group === section).map((f) => f.path), section).toEqual(menu);
    }
    const sidebar = groupSettingsItems(groups.find((g) => g.id === "settings")?.items ?? []).flatMap((g) => g.items).map((i) => i.href.split("?")[0]).filter((h) => featurePaths.has(h));
    expect(FEATURES.filter((f) => f.group === "Settings").map((f) => f.path)).toEqual(sidebar);
  });
  it("a feature's label is the menu label, for every section", () => {
    const labelOf = new Map(buildNav("admin", true, [], PRISM_CAPS).flatMap((g) => g.items).map((i) => [i.href.split("?")[0], i.label]));
    for (const f of FEATURES) {
      if (f.id === "activity") continue; // Activity log for admins, My activity for everyone else
      if (labelOf.has(f.path)) expect(f.label, f.id).toBe(labelOf.get(f.path));
    }
  });
});

describe("feature sections", () => {
  it("every feature belongs to a listed section, and every listed section has a feature", () => {
    for (const f of FEATURES) expect(FEATURE_GROUPS as readonly string[], f.id).toContain(f.group);
    for (const g of FEATURE_GROUPS) expect(FEATURES.some((f) => f.group === g), g).toBe(true);
  });
  it("a feature's section matches the menu its page appears in", () => {
    const menuOf = new Map<string, string>();
    for (const g of buildNav("admin", true, [], { prismAccess: true, prismManage: true })) for (const i of g.items) menuOf.set(i.href, g.label);
    for (const f of FEATURES.filter((x) => x.group !== "Settings")) {
      const href = [...menuOf.keys()].find((h) => h === f.path);
      if (href) expect(menuOf.get(href), f.id).toBe(f.group);
    }
  });
});
