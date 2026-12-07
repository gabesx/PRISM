import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CONSUMERS } from "./consumers";

// Honesty guard. The consumer matrix may only claim what the source tree actually does: nothing but the declared files may import the shared
// classification, and a consumer marked "integrated" must really import it. Moving a metric onto the resolver therefore has to be a deliberate, visible
// change to this list, not an accident.

const ROOT = join(process.cwd(), "src");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const IMPORT = /from\s+["']@\/lib\/classification(\/[a-z]+)?["']|import\(\s*["']@\/lib\/classification(\/[a-z]+)?["']\s*\)/;

const importers = walk(ROOT).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) && !f.includes(`${join("src", "lib", "classification")}`)).filter((f) => IMPORT.test(readFileSync(f, "utf8"))).map((f) => relative(process.cwd(), f).split("\\").join("/")).sort();

// Everything allowed to touch the resolver today. Adding a metric consumer here is the migration, and needs the activation approval that goes with it.
const ALLOWED = [
  "src/app/api/settings/config/route.ts", // save-time identity-conflict check
  "src/app/api/settings/jira-classification/preview/route.ts", // admin preview
  "src/app/api/settings/jira-classification/route.ts", // admin overview and policy writes
  "src/components/settings/JiraClassificationPanel.tsx", // Settings UI (type-only import, to type the API response)
  "src/lib/quality/mappings.ts", // Phase 6 identity (reads the same setting keys)
  "src/lib/quality/sources/load.ts", // read-only view on Quality Sources
];

describe("who imports the shared classification", () => {
  it("only the declared, non-metric entry points do", () => {
    expect(importers).toEqual([...ALLOWED].sort());
  });
  it("no live metric engine or loader imports it (so no published number can have changed)", () => {
    const metricFiles = ["src/lib/performance/sprintAnalytics", "src/lib/performance/releaseAnalytics", "src/lib/workload", "src/lib/capacity", "src/lib/delivery", "src/lib/forecast", "src/lib/quality/testcoverage", "src/lib/quality/defects", "src/lib/quality/release", "src/lib/risks", "src/lib/performance/team.ts", "src/lib/performance/trends.ts"];
    for (const f of importers) for (const m of metricFiles) expect(f.startsWith(m), `${f} must not use the resolver`).toBe(false);
  });
});

describe("the consumer matrix tells the truth", () => {
  it("every consumer marked integrated imports the classification in one of its listed files", () => {
    for (const c of CONSUMERS.filter((x) => x.status === "integrated")) {
      expect(c.files.some((f) => importers.includes(f)), c.module).toBe(true);
    }
  });
  it("no consumer marked anything else imports it", () => {
    for (const c of CONSUMERS.filter((x) => x.status !== "integrated")) {
      for (const f of importers) expect(c.files.some((cf) => f === cf || f.startsWith(`${cf}/`)), `${c.module} -> ${f}`).toBe(false);
    }
  });
  it("lists every phase's consumers and each entry names real files", () => {
    expect(new Set(CONSUMERS.map((c) => c.phase))).toEqual(new Set(["3", "4", "5", "6", "1-2", "QA", "all"]));
    for (const c of CONSUMERS) for (const f of c.files) expect(() => statSync(join(process.cwd(), f)), `${c.module}: ${f}`).not.toThrow();
  });
});
