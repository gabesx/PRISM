import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A11Y-06: every page names itself (WCAG 2.4.2), so tabs, history and screen readers can tell them apart. The root layout's template appends " · PRISM".
function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? pages(p) : n === "page.tsx" ? [p] : [];
  });
}
const root = new URL(".", import.meta.url).pathname;

describe("page titles", () => {
  const files = pages(root).filter((f) => f !== join(root, "page.tsx")); // the root page only redirects
  it("finds the pages", () => expect(files.length).toBeGreaterThanOrEqual(12));
  it.each(files.map((f) => [f.slice(root.length), f]))("%s sets a title", (_name, f) => {
    expect(readFileSync(f, "utf8")).toMatch(/export (const (metadata|generateMetadata)|async function generateMetadata)/);
  });
  it("the root layout has a title template", () => {
    expect(readFileSync(join(root, "layout.tsx"), "utf8")).toMatch(/template:\s*"%s · PRISM"/);
  });
});
