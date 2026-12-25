import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let path = "/prism";
vi.mock("next/navigation", () => ({ usePathname: () => path }));
import PrismFrame from "./PrismFrame";

const html = (p: string) => { path = p; return renderToStaticMarkup(<PrismFrame sidebar={<nav>SIDEBAR</nav>}><p>CONTENT</p></PrismFrame>); };

describe("PrismFrame", () => {
  it("keeps the sidebar and the centred column on the pull request pages", () => {
    for (const p of ["/prism", "/prism/authored", "/prism/pull-requests/12"]) expect(html(p), p).toContain("SIDEBAR");
  });
  it("keeps the sidebar on GitHub Docs too, at any depth, with the content taking the full width (no centred column)", () => {
    for (const p of ["/prism/docs", "/prism/docs/42", "/prism/docs/42/docs/guide.md"]) {
      const out = html(p);
      expect(out, p).toContain("SIDEBAR");
      expect(out, p).toContain("CONTENT");
      expect(out, p).not.toContain("max-w-[1280px]");
    }
  });
  it("does not treat a look-alike path as Docs", () => {
    expect(html("/prism/docsx")).toContain("SIDEBAR");
  });
  it("stacks on a small screen with the sidebar at its own height: the spare height goes to the content", () => {
    expect(html("/prism")).toMatch(/class="sb-grid[^"]*max-lg:grid-rows-\[auto_1fr\]/);
  });
  // A11Y-05: the first Tab stop skips the sidebar and lands on <main> (WCAG 2.4.1).
  it("starts with a skip link to the main region, on every layout", () => {
    for (const p of ["/prism", "/prism/docs/42"]) {
      const out = html(p);
      const skip = out.indexOf('href="#main-content"');
      expect(skip, p).toBeGreaterThan(-1);
      expect(skip, p).toBeLessThan(out.indexOf("SIDEBAR")); // before the sidebar in the tab order
      expect(out, p).toMatch(/<main id="main-content" tabindex="-1"/);
      expect(out.match(/<main /g), p).toHaveLength(1);
    }
  });
});
