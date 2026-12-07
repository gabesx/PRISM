import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every reliability route goes through deliveryGate with the flag and capability the brief assigns, and answers with the no-store helper.
const dir = __dirname;
const src = (p: string) => readFileSync(join(dir, p), "utf8");
const gates = (code: string) => [...code.matchAll(/export async function (\w+)[\s\S]*?deliveryGate\("(\w+)", "([\w.]+)"\)/g)].map((m) => `${m[1]} ${m[2]} ${m[3]}`);

describe("reliability routes", () => {
  it("are gated by the documented flag and capability", () => {
    expect(gates(src("route.ts"))).toEqual(["GET reliability delivery.view", "PATCH reliability delivery.manage_risks"]);
    expect(gates(src("flow/drilldown/route.ts"))).toEqual(["GET reliability delivery.view_evidence"]);
    expect(gates(src("evaluate/route.ts"))).toEqual(["POST reliability delivery.view"]);
    expect(gates(src("rules/route.ts"))).toEqual(["GET reliability delivery.view", "PUT reliability delivery.configure"]);
    expect(gates(src("history/route.ts"))).toEqual(["GET reliability delivery.view_evidence"]);
  });
  it("never import another agent's metric engines and never cache", () => {
    for (const f of ["route.ts", "flow/drilldown/route.ts", "evaluate/route.ts", "rules/route.ts", "history/route.ts"]) {
      const code = src(f);
      expect(code).not.toMatch(/delivery\/(dora|prflow|cicd)/);
      expect(code).not.toMatch(/s-maxage|revalidate|Cache-Control": "public/);
      expect(code).toContain('export const dynamic = "force-dynamic"');
    }
  });
  it("evaluate never persists unless explicitly asked, by a viewer allowed to", () => {
    const code = src("evaluate/route.ts");
    expect(code).toMatch(/b\.persist === true && \(!can\(g\.user, "delivery\.manage_risks"\) \|\| g\.scope\.restricted\)/);
    expect(code.indexOf("await persistDeliveryFindings")).toBeGreaterThan(code.indexOf("if (b.persist === true) {"));
  });
});
