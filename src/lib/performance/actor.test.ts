import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * `loadActorContext` is the single definition of the §2.4 read bootstrap.
 *
 * It exists because the SCM Dashboard and Events routes were written without it
 * and so returned org-wide activity to scoped actors — the duplication *was*
 * the bug. Three more copies survived that migration (`trendsScope.ts` and the
 * two person pages); they resolved the same scope, so nothing leaked, but an
 * edit to actor.ts would not have reached them.
 *
 * This test is the thing that keeps that from happening again: reach for
 * `resolveVisibleIds` or `repairStaleIdsScope` anywhere but actor.ts and it
 * fails, pointing you at the shared helper instead.
 */

const ALLOWED = new Set([
  join("src", "lib", "performance", "actor.ts"),
  // the definitions themselves
  join("src", "lib", "performance", "visibility.ts"),
  join("src", "lib", "performance", "visibility.test.ts"),
]);

const STEPS = ["resolveVisibleIds", "repairStaleIdsScope"];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("the §2.4 actor bootstrap has one definition", () => {
  it("is not re-implemented outside loadActorContext", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("src")) {
      if (ALLOWED.has(file)) continue;
      // A comment mentioning the helper is fine; calling it is not — so the
      // comments come out before we look for call sites.
      const body = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      const calls = STEPS.filter((step) => new RegExp(`\\b${step}\\s*\\(`).test(body));
      if (calls.length > 0) offenders.push(`${file} → ${calls.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });
});
