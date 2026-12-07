import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, gate, json } from "@/lib/capacity/gate";
import { loadDistribution } from "@/lib/workload/distributionLoad";
import { asOfParam, parseFilters, parsePeriod } from "@/lib/workload/params";

export const dynamic = "force-dynamic";

/**
 * Workload distribution for the viewer's scope: assigned active work, WIP, aging, blocked, priority/project/type/status/sprint/squad breakdowns,
 * concentration and weekly flow. ?start&end adds capacity next to the assigned work (never as a ratio between points and hours). Filters only narrow.
 */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const period = parsePeriod(q);
  if ("error" in period) return json({ message: period.error }, 422);
  try {
    const view = await loadDistribution(g.ctx, parseFilters(q), { asOf: asOfParam(q), period: period.period });
    return json({ view, capabilities: { individual: can(g.user, "capacity.view_individual") } });
  } catch (e) {
    return failure(e, "load workload distribution");
  }
}
