import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Performance is self-hosted. The Vercel Analytics and Speed Insights components request /_vercel/*/script.js, which
// nothing here serves, so they were console errors on every page. These guards keep them from coming back.

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx)$/.test(name) && !name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("no Vercel analytics or monitoring", () => {
  it("is not a dependency and has no vercel-build script", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => d.startsWith("@vercel/"))).toEqual([]);
    expect(Object.keys(pkg.scripts ?? {})).not.toContain("vercel-build");
  });

  it("is absent from the lockfile", () => {
    expect(readFileSync("package-lock.json", "utf8")).not.toMatch(/@vercel\/(analytics|speed-insights)/);
  });

  it("is not imported or referenced by any source file", () => {
    const offenders = sourceFiles("src").filter((f) => /@vercel\/|\/_vercel\//.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("has no vercel.json and no VERCEL runtime branches", () => {
    expect(existsSync("vercel.json")).toBe(false);
    const offenders = sourceFiles("src").filter((f) => /process\.env\.VERCEL|VERCEL_PROJECT/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the root layout mounts no third-party script components", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).not.toMatch(/SpeedInsights|Analytics|next\/script|<script/);
  });
});
