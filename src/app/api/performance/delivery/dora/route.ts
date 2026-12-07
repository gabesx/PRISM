import { NextRequest } from "next/server";
import { can } from "@/lib/delivery/access";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { summaryOf } from "@/lib/delivery/dora/engine";
import { DoraFilterError, loadDora } from "@/lib/delivery/dora/load";
import { parseDoraQuery } from "@/lib/delivery/dora/query";

export const dynamic = "force-dynamic";

/** DORA summary and trends for the repositories the viewer may see: aggregates only, never evidence rows (see ./drilldown). */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const q = parseDoraQuery(req.nextUrl.searchParams);
  if ("status" in q) return q;
  try {
    const { analysis, options, repositoryCount } = await loadDora(g.scope, q);
    return json({
      period: { from: q.period.from.toISOString(), to: q.period.to.toISOString() },
      filters: { bucket: q.bucket, repository: q.repositoryId, squad: q.squad, service: q.service },
      options, restricted: g.scope.restricted, repositoryCount,
      capabilities: { evidence: can(g.user, "delivery.view_evidence") },
      analysis: summaryOf(analysis),
    });
  } catch (e) {
    if (e instanceof DoraFilterError) return json({ message: e.message }, 404);
    console.error("dora summary failed", e);
    return json({ message: "Could not load the delivery metrics." }, 500);
  }
}
