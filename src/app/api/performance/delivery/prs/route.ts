import { NextRequest } from "next/server";
import { can } from "@/lib/delivery/access";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { boundedInt, filtersFrom, hoursList, resolveRepositories } from "@/lib/delivery/prflow/params";
import { loadPrSummary } from "@/lib/delivery/prflow/load";
import { DEFAULT_PARAMS } from "@/lib/delivery/prflow/engine";

export const dynamic = "force-dynamic";

/**
 * PR & Review Flow summary (aggregates only). Computed over the repositories the viewer may see and the selected filters:
 * ?from&to (YYYY-MM-DD, max 366 days), ?repository=<id>, ?squad=<name>, ?bucket=day|week, ?thresholds=24,72, ?minSample=.
 */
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
    const { summary, truncated } = await loadPrSummary(g.scope, resolved, f, new Date(), {
      bucket, thresholdsHours: hoursList(q.get("thresholds"), DEFAULT_PARAMS.thresholdsHours), minSample: boundedInt(q.get("minSample"), 1, 100, DEFAULT_PARAMS.minSample),
    });
    return json({ summary, truncated, options: resolved.options, restricted: g.scope.restricted, capabilities: { evidence: can(g.user, "delivery.view_evidence") } });
  } catch (e) {
    console.error("load PR flow failed:", e);
    return json({ message: "Could not load PR and review flow." }, 500);
  }
}
