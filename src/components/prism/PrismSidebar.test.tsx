import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = { path: "/prism", from: null as string | null };
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.from ? `from=${nav.from}` : ""), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./NotificationBell", () => ({ default: () => null }));
const { default: PrismSidebar } = await import("./PrismSidebar");
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);

describe("PrismSidebar", () => {
  it("has the four pull request views and GitHub Docs, then the two settings pages", () => {
    nav.path = "/prism";
    nav.from = null;
    expect(links(renderToStaticMarkup(<PrismSidebar />))).toEqual([["/prism", "Pull Request List"], ["/prism/authored", "Authored by me"], ["/prism/assigned", "Assigned to me"], ["/prism/review-requests", "Review Request"], ["/prism/docs", "GitHub Docs"], ["/settings/prism", "PRISM Integration"], ["/settings/account", "My GitHub account"]]);
  });
  it("marks the current view, and on a pull request page the view it was opened from", () => {
    nav.path = "/prism/assigned";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)/)?.[1]).toBe("Assigned to me");
    nav.path = "/prism/pull-requests/5";
    nav.from = "review";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)/)?.[1]).toBe("Review Request");
    nav.from = "https://evil.example";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)/)?.[1]).toBe("Pull Request List");
  });
  it("marks GitHub Docs on its pages, and then no pull request view", () => {
    for (const path of ["/prism/docs", "/prism/docs/123/README.md"]) {
      nav.path = path;
      expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)/)?.[1]).toBe("GitHub Docs");
    }
  });
  it("marks the settings page that is open, and no pull request view", () => {
    nav.path = "/settings/prism";
    expect(renderToStaticMarkup(<PrismSidebar />).match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]+)/)?.[1]).toBe("PRISM Integration");
  });
  it("is a labelled navigation landmark", () => {
    expect(renderToStaticMarkup(<PrismSidebar />)).toContain('<nav aria-label="PRISM"');
  });
});
