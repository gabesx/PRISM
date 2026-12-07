import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every release-quality route goes through qualityGate with the flag and capability the brief assigns, is dynamic and never cached.
const dir = __dirname;
const src = (p: string) => readFileSync(join(dir, p), "utf8");
const gates = (code: string) => [...code.matchAll(/export async function (\w+)[\s\S]*?qualityGate\("(\w+)", "([\w.]+)"\)/g)].map((m) => `${m[1]} ${m[2]} ${m[3]}`);

describe("release quality routes", () => {
  it("are gated by the documented flag and capability", () => {
    expect(gates(src("route.ts"))).toEqual(["GET release quality.view", "PATCH release quality.manage_risks"]);
    expect(gates(src("history/route.ts"))).toEqual(["GET release quality.view_evidence"]);
    expect(gates(src("evaluate/route.ts"))).toEqual(["POST release quality.view"]);
    expect(gates(src("rules/route.ts"))).toEqual(["GET release quality.view", "PUT release quality.configure"]);
    expect(gates(src("snapshots/route.ts"))).toEqual(["GET release quality.view", "POST release quality.snapshot"]);
  });
  it("are dynamic, never cached, and have no write path to a release", () => {
    for (const f of ["route.ts", "history/route.ts", "evaluate/route.ts", "rules/route.ts", "snapshots/route.ts"]) {
      const code = src(f);
      expect(code).not.toMatch(/s-maxage|revalidate|Cache-Control": "public/);
      expect(code).toContain('export const dynamic = "force-dynamic"');
      expect(code).not.toMatch(/jiraVersion\.(update|create|delete)|setVersionReportLink/);
    }
  });
  it("evaluate never persists unless explicitly asked, by a viewer allowed to", () => {
    const code = src("evaluate/route.ts");
    // persisting is an explicit, capability-gated, audited ORGANISATION-WIDE system evaluation (see systemEvaluation.route.test.ts for the behaviour)
    expect(code).toMatch(/if \(b\.persist === true\) \{\s*if \(!can\(g\.user, "quality\.manage_risks"\)\) return json\(\{ message: "Forbidden\." \}, 403\);/);
    expect(code.indexOf("await recordEvaluationStarted")).toBeGreaterThan(code.indexOf("if (b.persist === true)"));
    expect(code.indexOf("await persistQualityFindings")).toBeGreaterThan(code.indexOf("await recordEvaluationStarted"));
  });
  it("a release the viewer cannot see answers exactly like a missing one", () => {
    expect(src("route.ts")).toMatch(/p === "not_found" \? json\(\{ message: "Release not found\." \}, 404\)/);
    expect(src("snapshots/route.ts")).toMatch(/Release not found/);
    expect(src("history/route.ts")).toMatch(/Release not found/);
  });
});
