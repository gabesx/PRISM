import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The PRISM layout is its own authorization boundary. Rendered here as a function (no browser): the returned element tree is searched for the
 * notice or the shell. Proven: every signed-in person opens it; a switched-off PRISM shows a notice; only an admin is offered the settings link.
 */
const user = { current: null as null | { id: number; name: string; role: string; mustChangePassword: boolean } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user.current, hasPermission: (u: { role: string }, p: string) => u.role === "admin" && p === "manage_settings" }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-pathname": "/prism" }) }));
const flag = { on: true };
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => flag.on }));
vi.mock("@/lib/activity/store", () => ({ isActivityLogEnabled: async () => false, canRecordActivity: () => false }));
vi.mock("@/lib/branding/shell", () => ({ getShellBranding: async () => ({ name: null, logoUrl: null, faviconUrl: null }) }));
const hiddenIds = { ids: [] as string[] };
vi.mock("@/lib/shellHidden", () => ({ hiddenFeatureIds: async () => hiddenIds.ids }));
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
const as = (role: string) => {
  user.current = { id: 5, name: "Sam", role, mustChangePassword: false };
};
const render = () => PrismLayout({ children: "page" as ReactNode });

beforeEach(() => {
  flag.on = true;
  hiddenIds.ids = [];
  user.current = null;
});

describe("PrismLayout", () => {
  it("redirects a signed-out visitor to sign in", async () => {
    await expect(render()).rejects.toThrow("REDIRECT:/login?session=expired");
  });
  it("opens for every signed-in person and shows the PRISM shell, not a notice", async () => {
    for (const role of ["user", "manager", "supervisor"]) {
      as(role);
      const tree = await render();
      expect(find(tree, "PrismNotice"), role).toHaveLength(0);
      const header = find(tree, "AppHeader")[0];
      expect(header.props.homeHref).toBe("/prism");
      const groups = header.props.navGroups as { id: string; items: { href: string }[] }[];
      expect(groups.map((g) => g.id)).toEqual(["prism"]); // no settings link for a non-admin
      expect(groups.flatMap((g) => g.items.map((i) => i.href)).every((h) => h.startsWith("/prism"))).toBe(true);
    }
  });
  it("shows a notice instead of the shell while PRISM is switched off", async () => {
    as("user");
    flag.on = false;
    expect(find(await render(), "PrismNotice")[0].props.title).toContain("switched off");
  });
  it("adds the PRISM Integration link to the menu of an admin", async () => {
    as("admin");
    const header = find(await render(), "AppHeader")[0];
    const groups = header.props.navGroups as { id: string; items: { href: string }[] }[];
    expect(groups.map((g) => g.id)).toEqual(["prism", "settings"]);
    expect(groups[1].items.map((i) => i.href)).toEqual(["/settings/prism"]);
  });
});
