import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Phase 6 computes every response for its own viewer and sends it `private, no-store`. It must never read or write the shared performance cache
// (lib/performance/cache): that is how a hidden defect or test's figure could reach a restricted viewer.
const ROOTS = ["src/lib/quality", "src/app/api/performance/quality"];
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

describe("Phase 6 stays out of the shared cache", () => {
  const files = ROOTS.flatMap(walk).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  it("covers the Phase 6 source", () => expect(files.length).toBeGreaterThan(30));
  it.each(files)("%s does not import the shared cache", (f) => {
    const src = readFileSync(f, "utf8");
    expect(src).not.toMatch(/performance\/cache["']/);
    expect(src).not.toMatch(/\bcached\(|\bunstable_cache|"use cache"|revalidate\s*=/);
  });
  it("every Phase 6 API route is dynamic (no static or ISR caching)", () => {
    for (const f of files.filter((x) => x.endsWith("route.ts"))) expect(readFileSync(f, "utf8"), f).toMatch(/export const dynamic = "force-dynamic"/);
  });
});
