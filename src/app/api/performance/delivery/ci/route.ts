import { NextRequest } from "next/server";
import { can } from "@/lib/delivery/access";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { boundedInt, filtersFrom, resolveRepositories } from "@/lib/delivery/prflow/params";
import { loadCiSummary } from "@/lib/delivery/cicd/load";
import { DEFAULT_CI_PARAMS } from "@/lib/delivery/cicd/engine";

export const dynamic = "force-dynamic";

/** CI/CD Health summary (aggregates only), over visible repositories and the selected filters. ?from&to&repository&squad&bucket&minSample&failureRuns&flakyCommits. */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const f = filtersFrom(q);
  if ("status" in f) return f;
  try {
    const resolved = await resolveRepositories(g.scope, f);
    if (resolved.notFound) return json({ message: "Repository not found." }, 404);
    const bucket = q.get("bucket") === "day" ? "day" : q.get("bucket") === "week" ? "week" : (f.range.to.getTime() - f.range.from.getTime()) / 86_400_000 <= 31 ? "day" : "week";
    const { summary, truncated } = await loadCiSummary(g.scope, resolved, f, new Date(), {
      bucket, minSample: boundedInt(q.get("minSample"), 1, 100, DEFAULT_CI_PARAMS.minSample),
      repeatedFailureRuns: boundedInt(q.get("failureRuns"), 2, 50, DEFAULT_CI_PARAMS.repeatedFailureRuns), minFlakyCommits: boundedInt(q.get("flakyCommits"), 1, 50, DEFAULT_CI_PARAMS.minFlakyCommits),
    });
    return json({ summary, truncated, options: resolved.options, restricted: g.scope.restricted, capabilities: { evidence: can(g.user, "delivery.view_evidence") } });
  } catch (e) {
    console.error("load CI health failed:", e);
    return json({ message: "Could not load CI/CD health." }, 500);
  }
}
