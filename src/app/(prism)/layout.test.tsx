import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The PRISM layout is its own authorization boundary. Rendered here as a function (no browser): the returned element tree is searched for the
 * notice or the shell. Proven: prism_access alone opens it WITHOUT access_performance; access_performance alone does not; prism_manage alone
 * does not (it is not a content permission); a switched-off PRISM shows a notice; the shell never offers a performance menu or a link that
 * would answer 403 to a person without performance access.
 */
const user = { current: null as null | { id: number; name: string; role: string; extraPermissions: string | null; mustChangePassword: boolean } };
const performanceAccess = { on: false };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user.current, hasPermission: (_u: unknown, p: string) => (p === "access_performance" ? performanceAccess.on : false) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-pathname": "/prism" }) }));
const flag = { on: true };
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => flag.on }));
vi.mock("@/lib/activity/store", () => ({ isActivityLogEnabled: async () => false, canRecordActivity: () => false }));
vi.mock("@/lib/branding/shell", () => ({ getShellBranding: async () => ({ name: null, logoUrl: null, faviconUrl: null }) }));
const hiddenIds = { ids: [] as string[] };
vi.mock("@/lib/shellHidden", () => ({ hiddenFeatureIds: async () => hiddenIds.ids }));
vi.mock("@/lib/performance/visibility", () => ({ selfJiraUserIds: async () => [7] }));
const denied = { ids: [] as string[] };
vi.mock("@/lib/roles/access", () => ({ deniedPagesFor: async () => denied.ids }));
vi.mock("@/components/ActivityTracker", () => ({ default: () => null }));

const { default: PrismLayout } = await import("./layout");

type El = ReactElement<{ children?: ReactNode; [k: string]: unknown }>;
const walk = (node: ReactNode, visit: (el: El) => void): void => {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (node && typeof node === "object" && "props" in node) {
    visit(node as El);
    walk((node as El).props.children, visit);
  }
};
const find = (root: ReactNode, name: string): El[] => {
  const out: El[] = [];
  walk(root, (el) => {
    const t = el.type as { name?: string } | string;
    if (typeof t !== "string" && t.name === name) out.push(el);
  });
  return out;
};
const as = (role: string, extra: string[] = [], perf = false) => {
  user.current = { id: 5, name: "Sam", role, extraPermissions: extra.length ? JSON.stringify(extra) : null, mustChangePassword: false };
  performanceAccess.on = perf;
};
const render = () => PrismLayout({ children: "page" as ReactNode });

beforeEach(() => {
  flag.on = true;
  denied.ids = [];
  hiddenIds.ids = [];
  user.current = null;
});

describe("PrismLayout", () => {
  it("redirects a signed-out visitor to sign in", async () => {
    await expect(render()).rejects.toThrow("REDIRECT:/login?session=expired");
  });
  it("opens for prism_access WITHOUT access_performance, and shows the PRISM shell, not a notice", async () => {
    as("user", ["prism_access"], false);
    const tree = await render();
    expect(find(tree, "PrismNotice")).toHaveLength(0);
    const header = find(tree, "AppHeader")[0];
    expect(header).toBeTruthy();
    expect(header.props.homeHref).toBe("/prism");
    const groups = header.props.navGroups as { id: string; items: { href: string }[] }[];
    expect(groups.map((g) => g.id)).toEqual(["prism"]);
    expect(groups.flatMap((g) => g.items.map((i) => i.href)).every((h) => h.startsWith("/prism"))).toBe(true); // no performance menu at all
  });
  it("refuses access_performance alone: performance access does not open PRISM", async () => {
    as("manager", [], true);
    const tree = await render();
    expect(find(tree, "PrismNotice")[0].props.title).toContain("403");
    expect(find(tree, "AppHeader")).toHaveLength(0);
  });
  it("refuses prism_manage alone (an Admin): administering PRISM is not permission to open repository content", async () => {
    as("admin", [], true);
    const tree = await render();
    expect(find(tree, "PrismNotice")[0].props.title).toContain("403");
  });
  it("shows a notice instead of the shell while PRISM is switched off", async () => {
    as("user", ["prism_access"]);
    flag.on = false;
    expect(find(await render(), "PrismNotice")[0].props.title).toContain("switched off");
  });
  it("gives a person who can ALSO open the dashboard the full menu (so PRISM is not a dead end), and the dashboard as home", async () => {
    as("admin", ["prism_access"], true);
    const header = find(await render(), "AppHeader")[0];
    expect(header.props.navGroups).toBeUndefined(); // AppHeader builds Performance, Planning, Delivery, Quality, PRISM and Settings itself
    expect(header.props.homeHref).toBe("/performance");
    expect(header.props.canAccessPrism).toBe(true);
    expect(header.props.canManagePrism).toBe(true);
    expect(header.props.selfJiraUserId).toBe(7);
  });
  it("keeps the PRISM-only menu for a person who cannot open the dashboard, with no link to Settings pages they cannot open", async () => {
    as("user", ["prism_access"], false);
    const header = find(await render(), "AppHeader")[0];
    expect((header.props.navGroups as { id: string }[]).map((g) => g.id)).toEqual(["prism"]);
    expect(header.props.homeHref).toBe("/prism");
  });
  it("adds the PRISM Integration link to the PRISM-only menu for a person who also administers PRISM (that page opens without dashboard access)", async () => {
    as("user", ["prism_access", "prism_manage"], false);
    const header = find(await render(), "AppHeader")[0];
    const groups = header.props.navGroups as { id: string; items: { href: string }[] }[];
    expect(groups.map((g) => g.id)).toEqual(["prism", "settings"]);
    expect(groups[1].items.map((i) => i.href)).toEqual(["/settings/prism"]);
  });
  it("applies the role's page access: a role denied the PRISM page gets the no-access notice", async () => {
    as("user", ["prism_access"]);
    denied.ids = ["prism-home"];
    const tree = await render();
    expect(find(tree, "PrismNotice")[0].props.title).toContain("access");
  });
});
