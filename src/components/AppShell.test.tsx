import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const views: Record<number, { id: number; name: string; href: string }[]> = { 1: [{ id: 11, name: "Mine", href: "/prism?q=a" }], 2: [{ id: 22, name: "Theirs", href: "/prism?q=b" }] };
const pinnedSavedViews = vi.fn(async (id: number) => views[id]);
const getSetting = vi.fn(async (): Promise<unknown> => ["docs"]);
vi.mock("@/lib/prism/pulls/savedViews", () => ({ pinnedSavedViews }));
vi.mock("@/lib/settings", () => ({ getSetting }));
vi.mock("next/navigation", () => ({ usePathname: () => "/prism", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
const { default: AppShell } = await import("./AppShell");
const html = async () => renderToStaticMarkup(await AppShell({ user: { id: 1, name: "Emile" }, children: <p>page</p> }));

beforeEach(() => vi.clearAllMocks());

describe("AppShell", () => {
  it("asks only for the signed-in person's own pinned views", async () => {
    const h = await html();
    expect(pinnedSavedViews.mock.calls).toEqual([[1]]);
    expect(h).toContain("Mine");
    expect(h).not.toContain("Theirs");
    expect(h).not.toContain("GitHub Docs");
  });
  it("keeps the sidebar when the views or the setting cannot be read", async () => {
    pinnedSavedViews.mockRejectedValueOnce(new Error("down"));
    getSetting.mockRejectedValueOnce(new Error("down"));
    const h = await html();
    expect(h).toContain("Pull Request List");
    expect(h).toContain("GitHub Docs");
    expect(h).toContain("page");
  });
});
