import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Settings navigation (the list on every Settings page) must list PRISM Integration for a person who administers PRISM, and for no one else. */
const user = { current: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user.current, hasPermission: (u: { role: string }, p: string) => u.role === "admin" || p === "access_performance" }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => [] }));
vi.mock("@/lib/roles/access", () => ({ deniedPagesFor: async () => [] }));
vi.mock("@/components/SettingsNav", () => ({ default: () => null }));

const { default: SettingsLayout } = await import("./layout");

type El = ReactElement<{ children?: ReactNode; items?: { href: string }[] }>;
const navItems = async (): Promise<string[]> => {
  const tree = (await SettingsLayout({ children: "page" as ReactNode })) as El;
  const found: El[] = [];
  const walk = (n: ReactNode): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n && typeof n === "object" && "props" in n) {
      if ((n as El).props.items) found.push(n as El);
      walk((n as El).props.children);
    }
  };
  walk(tree);
  return (found[0]?.props.items ?? []).map((i) => i.href);
};

beforeEach(() => (user.current = null));

describe("Settings navigation", () => {
  it("lists PRISM Integration for an administrator (prism_manage)", async () => {
    user.current = { id: 1, role: "admin", extraPermissions: null };
    expect(await navItems()).toContain("/settings/prism");
  });
  it("does not list it for a manager, who has no prism_manage", async () => {
    user.current = { id: 2, role: "manager", extraPermissions: null };
    expect(await navItems()).not.toContain("/settings/prism");
  });
  it("lists nothing for a signed-out visitor", async () => {
    expect(await navItems()).toEqual([]);
  });
});
