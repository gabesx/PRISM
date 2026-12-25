import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
const layout = readFileSync(new URL("./layout.tsx", import.meta.url), "utf8");

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

// A11Y-09: Tailwind's `ring` is a box-shadow and forced-colors mode removes box-shadows, so without this rule a focused control shows nothing there.
// Browser-verified (headless Chrome, forced-colors emulation); this keeps the rule from being deleted unnoticed.
describe("globals.css", () => {
  it("gives every keyboard-focused element a visible outline in forced-colors mode", () => {
    const block = css.match(/@media \(forced-colors: active\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(block).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight/);
  });
  // A11Y-02: muted text is `text-slate-500` almost everywhere; at Tailwind's own value it fails 4.5:1 on the page background (4.35:1).
  it("keeps slate-500 text above 4.5:1 on the light page background, and dark mode re-points it", () => {
    const light = css.match(/:root\s*\{[^}]*--color-slate-500:\s*(#[0-9a-f]{6})/i)?.[1];
    expect(light).toBeTruthy();
    expect(ratio(light!, "#f1f5f9")).toBeGreaterThanOrEqual(4.5); // .app-bg
    expect(ratio(light!, "#ffffff")).toBeGreaterThanOrEqual(4.5); // cards
    expect(css).toMatch(/\.dark\s*\{[^}]*--color-slate-500:/);
  });
  it("keeps coloured text readable in dark mode: every accent used as text is re-pointed and at least 4.5:1 on a dark card", () => {
    const dark = css.match(/\n\.dark\s*\{([^}]*)\}/)?.[1] ?? "";
    for (const family of ["indigo", "amber", "red", "emerald", "sky", "violet", "orange"]) for (const shade of [600, 700, 800]) {
      if (family === "indigo" && shade === 600) continue; // a button background, with white text on it
      const hex = dark.match(new RegExp(`--color-${family}-${shade}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
      expect(hex, `${family}-${shade}`).toBeTruthy();
      expect(ratio(hex!, "#101830"), `${family}-${shade}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("declares the colour schemes it supports (DARK-01): light in :root, dark under .dark, and both in the viewport meta", () => {
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light;/);
    expect(css).toMatch(/\.dark\s*\{[^}]*color-scheme:\s*dark;/);
    expect(layout).toMatch(/colorScheme:\s*"light dark"/);
  });
});
