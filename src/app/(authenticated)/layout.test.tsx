import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The performance shell for a person WITHOUT access_performance: it normally refuses them (403, or a redirect into PRISM), with two exceptions, My account and, new,
 * PRISM Integration for a person who administers PRISM (for example through a role based on User). Rendered as a function (no browser).
 */
const user = { current: null as null | { id: number; name: string; role: string; extraPermissions: string | null; mustChangePassword: boolean } };
const path = { current: "/settings/prism" };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user.current, hasPermission: (_u: unknown, p: string) => (p === "access_performance" ? false : false) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-pathname": path.current }) }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => true }));
vi.mock("@/lib/activity/store", () => ({ isActivityLogEnabled: async () => false, canRecordActivity: () => false }));
vi.mock("@/lib/branding/shell", () => ({ getShellBranding: async () => ({ name: null, logoUrl: null, faviconUrl: null }) }));
vi.mock("@/lib/shellHidden", () => ({ hiddenFeatureIds: async () => [] }));
vi.mock("@/lib/performance/visibility", () => ({ selfJiraUserIds: async () => [] }));
const denied = { ids: [] as string[] };
vi.mock("@/lib/roles/access", () => ({ deniedPagesFor: async () => denied.ids }));
vi.mock("@/components/ActivityTracker", () => ({ default: () => null }));

const { default: Layout } = await import("./layout");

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
const as = (role: string, extra: string[] = [], mustChange = false) => (user.current = { id: 5, name: "Sam", role, extraPermissions: extra.length ? JSON.stringify(extra) : null, mustChangePassword: mustChange });
const render = () => Layout({ children: "page" as ReactNode });
const text = (root: ReactNode) => {
  let t = "";
  walk(root, (el) => { if (typeof el.props.children === "string") t += el.props.children; });
  return t;
};

beforeEach(() => {
  path.current = "/settings/prism";
  denied.ids = [];
  user.current = null;
});

describe("PRISM Integration without access_performance", () => {
  it("opens for a person with prism_manage, in a minimal shell with the Settings link and no performance menu", async () => {
    as("user", ["prism_manage"]);
    const out = await render();
    expect(text(out)).toContain("page");
    const header = find(out, "AppHeader")[0];
    const groups = header.props.navGroups as { id: string; items: { href: string }[] }[];
    expect(groups.map((g) => g.id)).toEqual(["settings"]); // no PRISM views: they hold no prism_access
    expect(groups[0].items.map((i) => i.href)).toEqual(["/settings/prism"]);
    expect(header.props.canManageUsers).toBe(false);
  });
  it("also lists the PRISM views for a person who can open them too", async () => {
    as("user", ["prism_manage", "prism_access"]);
    const groups = find(await render(), "AppHeader")[0].props.navGroups as { id: string }[];
    expect(groups.map((g) => g.id)).toEqual(["prism", "settings"]);
  });
  it("is only for that one page: any other performance page is still refused (a redirect into PRISM for a PRISM user, a 403 otherwise)", async () => {
    path.current = "/settings/roles";
    as("user", ["prism_manage"]);
    expect(text(await render())).toContain("403");
    as("user", ["prism_manage", "prism_access"]);
    await expect(render()).rejects.toThrow("REDIRECT:/prism");
  });
  it("is closed to a plain user, to PRISM content access alone, and while a password change is forced", async () => {
    as("user");
    expect(text(await render())).toContain("403");
    as("user", ["prism_access"]);
    await expect(render()).rejects.toThrow("REDIRECT:/prism");
    as("user", ["prism_manage"], true);
    expect(text(await render())).toContain("403");
  });
  it("applies the role's page access: a role denied the PRISM Integration page gets the no-access notice", async () => {
    as("user", ["prism_manage"]);
    denied.ids = ["prism-settings"];
    const out = await render();
    expect(find(out, "NoAccessNotice")).toHaveLength(1);
    expect(text(out)).not.toContain("page");
  });
});
