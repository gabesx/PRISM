import { NextRequest } from "next/server";
import { can } from "@/lib/quality/access";
import { json, qualityGate } from "@/lib/quality/gate";
import { qualityScope } from "@/lib/quality/scope";
import { analyse } from "@/lib/quality/testcoverage/engine";
import { filterOutsideOptions, loadCoverageInput, loadOptions } from "@/lib/quality/testcoverage/load";
import { filtersFrom } from "@/lib/quality/testcoverage/params";

export const dynamic = "force-dynamic";

/**
 * Test coverage summary (aggregates only), for the viewer's scope and these filters:
 * ?project=KEY ?squad=NAME ?release=<version id> ?from&to (YYYY-MM-DD, at most 366 days) ?basis=created|resolved ?asOf=YYYY-MM-DD.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view");
  if (!g.ok) return g.response;
  const now = new Date();
  const f = filtersFrom(req.nextUrl.searchParams, now);
  if ("status" in f) return f;
  try {
    const options = await loadOptions(g.scope, f.project);
    if (filterOutsideOptions(f, options)) return json({ message: "Not found." }, 404);
    const scope = await qualityScope(g.user, { project: f.project, squad: f.squad });
    const evidence = can(g.user, "quality.view_evidence");
    const loaded = await loadCoverageInput(scope, f, evidence, now);
    if (f.release !== null && !loaded.release) return json({ message: "Release not found." }, 404);
    const { summary } = analyse(loaded.input);
    return json({
      summary, options, restricted: g.scope.restricted, release: loaded.release ? { id: loaded.release.id, name: loaded.release.name } : null,
      capabilities: { evidence, snapshot: can(g.user, "quality.snapshot") && !g.scope.restricted },
    });
  } catch (e) {
    console.error("load test coverage failed:", e);
    return json({ message: "Could not load test coverage." }, 500);
  }
}
