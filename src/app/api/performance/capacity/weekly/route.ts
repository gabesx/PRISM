import { NextRequest } from "next/server";
import { isYmd } from "@/lib/capacity/calc";
import { failure, gate, json, squadFrom } from "@/lib/capacity/gate";
import { ALL_SQUADS } from "@/lib/capacity/allSquads";
import { listSquads, loadAllSquadsHeatmap, loadCapacityHeatmap, MAX_HEATMAP_WEEKS } from "@/lib/capacity/load";

export const dynamic = "force-dynamic";

/**
 * Capacity heatmap data: ?squad&start=YYYY-MM-DD&weeks=1..26. Computed from the people in the viewer's scope only; per-person rows need
 * capacity.view_individual, otherwise only squad totals per week (small groups suppressed).
 */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const squad = squadFrom(q);
  const start = q.get("start") ?? "";
  const weeks = Number(q.get("weeks") ?? "8");
  if (!isYmd(start)) return json({ message: "start is required (YYYY-MM-DD)." }, 422);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > MAX_HEATMAP_WEEKS) return json({ message: `weeks must be a whole number from 1 to ${MAX_HEATMAP_WEEKS}.` }, 422);
  try {
    if (squad === ALL_SQUADS) return json({ heatmap: await loadAllSquadsHeatmap(g.ctx, start, weeks) });
    // A squad the viewer cannot see is indistinguishable from one that does not exist.
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    return json({ heatmap: await loadCapacityHeatmap(g.ctx, squad, start, weeks) });
  } catch (e) {
    return failure(e, "load capacity heatmap");
  }
}
