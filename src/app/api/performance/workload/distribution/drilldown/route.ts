import { NextRequest } from "next/server";
import { failure, gate, json } from "@/lib/capacity/gate";
import { loadDrilldown } from "@/lib/workload/distributionLoad";
import { asOfParam, parseFilters, parsePaging } from "@/lib/workload/params";

export const dynamic = "force-dynamic";
const DIMENSIONS = ["priority", "project", "type", "status", "squad", "sprint", "aging", "wip", "unassigned", "blocked"] as const;

/** The issues behind one figure, inside the same scope and filters as the aggregate (so a count and its drilldown always agree). */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const dimension = q.get("dimension") as (typeof DIMENSIONS)[number] | null;
  if (!dimension || !DIMENSIONS.includes(dimension)) return json({ message: "dimension is not valid." }, 422);
  const paging = parsePaging(q);
  if ("error" in paging) return json({ message: paging.error }, 422);
  try {
    return json(await loadDrilldown(g.ctx, parseFilters(q), { dimension, value: (q.get("value") ?? "").slice(0, 100) }, { asOf: asOfParam(q), ...paging }));
  } catch (e) {
    return failure(e, "load the drilldown");
  }
}
