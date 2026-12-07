import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNav } from "@/lib/nav";
import { FEATURES } from "@/lib/features";

/**
 * One name per Settings page, everywhere: the navigation item, the breadcrumb (which prints the item's label) and the
 * page's own heading. The headings are server components, so this reads their source for the h1 text.
 */
const PAGE_SOURCE: Record<string, string> = {
  "/settings": "src/app/(authenticated)/settings/page.tsx",
  "/settings/branding": "src/components/BrandingSettingsForm.tsx",
  "/settings/auth": "src/components/AuthSettingsForm.tsx",
  "/settings/users": "src/app/(authenticated)/settings/users/page.tsx",
  "/settings/alerts": "src/components/AlertSettingsForm.tsx",
  "/settings/data-health": "src/components/DataHealthView.tsx",
  "/settings/squad": "src/app/(authenticated)/settings/squad/page.tsx",
  "/settings/workload-analysis": "src/app/(authenticated)/settings/workload-analysis/page.tsx",
  "/settings/people-groups": "src/app/(authenticated)/settings/people-groups/page.tsx",
  "/settings/api-contract": "src/components/ApiContractView.tsx",
  "/settings/tcms": "src/components/TcmsSettingsForm.tsx",
  "/settings/account": "src/app/(authenticated)/settings/account/page.tsx",
  "/settings/activity": "src/app/(authenticated)/settings/activity/page.tsx",
  "/settings/roles": "src/components/RolesAccessManager.tsx",
  "/performance/delivery/sources": "src/components/performance/delivery/sources/SourcesView.tsx",
  "/performance/quality/sources": "src/components/performance/quality/sources/SourcesView.tsx",
};

describe("Settings labels match page headings", () => {
  const settingsOf = (role: string, canManageUsers: boolean) => buildNav(role, canManageUsers).filter((g) => g.id === "settings").flatMap((g) => g.items);
  const adminItems = settingsOf("admin", true);
  // every distinct label a role can see: the admin's pages, plus the manager's On leave and My activity
  const items = [...new Map([...adminItems, ...settingsOf("manager", false)].map((i) => [i.label, i])).values()];

  it.each(items)("$label ($href)", (item) => {
    const source = readFileSync(PAGE_SOURCE[item.href.split("?")[0]], "utf8");
    const headings = [...source.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    // SettingsPageHeader renders the <h1> from its title prop.
    headings.push(...[...source.matchAll(/<SettingsPageHeader\s+title="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&")));
    const matches = headings.some((h) => h.includes(item.label));
    expect(matches, `no <h1> for "${item.label}" in ${PAGE_SOURCE[item.href.split("?")[0]]}`).toBe(true);
  });

  it("the feature toggle names the same pages the same way", () => {
    const nav = new Map(adminItems.map((i) => [i.href.split("?")[0], i.label]));
    for (const f of FEATURES.filter((x) => x.group === "Settings" && nav.has(x.path))) {
      if (f.id === "activity") continue; // shown as Activity log for admins and My activity for everyone else
      expect(f.label, f.path).toBe(nav.get(f.path));
    }
  });
});
