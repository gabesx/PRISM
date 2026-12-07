import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// TYPO-01: text sized in pixels ignores the browser's font-size setting (MWG `typography`). Tailwind's named sizes and rem values scale; keep it that way.
function tsx(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsx(p) : n.endsWith(".tsx") && !n.includes(".test.") ? [p] : [];
  });
}
describe("font sizes", () => {
  it("uses no pixel font sizes (the one 5px logo mark is aria-hidden decoration)", () => {
    const root = new URL("..", import.meta.url).pathname;
    const hits = tsx(root).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/text-\[\d+(?:\.\d+)?px\]/g)].map((m) => `${f.slice(root.length)}: ${m[0]}`));
    expect(hits.filter((h) => !h.endsWith("text-[5px]"))).toEqual([]);
  });
});
