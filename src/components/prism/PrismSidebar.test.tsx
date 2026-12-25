import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = { path: "/prism", from: null as string | null };
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.from ? `from=${nav.from}` : ""), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./NotificationBell", () => ({ default: () => null }));
const { default: PrismSidebar, isViewOpen } = await import("./PrismSidebar");
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span[^>]*>)?([^<]+)(?:<\/span>)?<\/a>/g)].map((m) => [m[1], m[2]]);

describe("PrismSidebar", () => {
  it("has the four pull request views, Insights and GitHub Docs", () => {
    nav.path = "/prism";
    nav.from = null;
    expect(links(renderToStaticMarkup(<PrismSidebar />))).toEqual([["/prism", "Pull Request List"], ["/prism/authored", "Authored by me"], ["/prism/assigned", "Assigned to me"], ["/prism/review-requests", "Review Request"], ["/prism/insights", "Insights"], ["/prism/docs", "GitHub Docs"]]);
  });
  it("marks the current view, and on a pull request page the view it was opened from", () => {
    nav.path = "/prism/assigned";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span[^>]*>)?([^<]+)/)?.[1]).toBe("Assigned to me");
    nav.path = "/prism/pull-requests/5";
    nav.from = "review";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span[^>]*>)?([^<]+)/)?.[1]).toBe("Review Request");
    nav.from = "https://evil.example";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span[^>]*>)?([^<]+)/)?.[1]).toBe("Pull Request List");
  });
  it("marks GitHub Docs on its pages, and then no pull request view", () => {
    for (const path of ["/prism/docs", "/prism/docs/123/README.md"]) {
      nav.path = path;
      expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span[^>]*>)?([^<]+)/)?.[1]).toBe("GitHub Docs");
    }
  });
  it("has no Settings entry (it is an easter egg) and highlights nothing on /settings", () => {
    nav.path = "/settings";
    const html = renderToStaticMarkup(<PrismSidebar />);
    expect(html).not.toContain("/settings");
    expect(html).not.toContain('aria-current="page"');
  });
  it("shows who is signed in at the bottom, after the menu", () => {
    const html = renderToStaticMarkup(<PrismSidebar userName="Emile" />);
    expect(html.indexOf("Emile")).toBeGreaterThan(html.indexOf("GitHub Docs"));
  });
  it("makes the profile block the GitHub menu: a closed button, nothing fetched until it is opened", () => {
    const html = renderToStaticMarkup(<PrismSidebar userName="Emile" />);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"/);
    expect(html).not.toContain("aria-haspopup"); // the panel is a region, not a menu (A11Y-08)
    expect(html).not.toContain("Link GitHub account");
  });
  it("is a labelled navigation landmark", () => {
    expect(renderToStaticMarkup(<PrismSidebar />)).toContain('<nav aria-label="PRISM"');
  });
  it("hides the entries turned off in Settings, but never the Pull Request List", () => {
    nav.path = "/prism";
    nav.from = null;
    expect(links(renderToStaticMarkup(<PrismSidebar hidden={["authored", "docs"]} />)).map((l) => l[1])).toEqual(["Pull Request List", "Assigned to me", "Review Request", "Insights"]);
    expect(links(renderToStaticMarkup(<PrismSidebar hidden={["all", "authored", "assigned", "review-requests", "insights", "docs"]} />)).map((l) => l[1])).toEqual(["Pull Request List"]);
  });
  it("lists the pinned saved views under the entries, and an open one is the only current page", () => {
    nav.path = "/prism";
    nav.from = null;
    const html = renderToStaticMarkup(<PrismSidebar pinned={[{ id: 7, name: "My bugs", href: "/prism?q=label%3Abug" }, { id: 8, name: "Everything", href: "/prism" }]} />);
    expect(html.indexOf("My bugs")).toBeGreaterThan(html.indexOf("GitHub Docs"));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*href="\/prism"[^>]*>[\s\S]{0,400}Everything|title="Everything" aria-current="page"/);
    expect(renderToStaticMarkup(<PrismSidebar />)).not.toContain("Saved views");
  });
  it("recognises a saved view by its list, search and tab, on any page of its results", () => {
    const at = (s: string) => new URLSearchParams(s);
    expect(isViewOpen("/prism?q=label%3Abug", "/prism", at("q=label:bug&page=3"))).toBe(true);
    expect(isViewOpen("/prism?q=label%3Abug", "/prism", at("q=label:bug&tab=closed"))).toBe(false);
    expect(isViewOpen("/prism?q=label%3Abug", "/prism/authored", at("q=label:bug"))).toBe(false);
  });
});
