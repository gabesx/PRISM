import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, gate, json, periodFrom, squadFrom } from "@/lib/capacity/gate";
import { ALL_SQUADS } from "@/lib/capacity/allSquads";
import { listSquads, loadAllSquadsCapacity, loadSquadCapacity } from "@/lib/capacity/load";

export const dynamic = "force-dynamic";

/**
 * Capacity overview (?squad=__all__ returns the All-squads aggregate under `all`). Without ?squad: the squads the viewer may pick. With ?squad&start&end: that squad's capacity for the period, computed from
 * the people in the viewer's scope only (see lib/capacity/load.ts). ?days=1 adds the per-day calendar (viewers with individual access only).
 */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  try {
    const squads = await listSquads(g.ctx);
    const caps = { individual: can(g.user, "capacity.view_individual"), edit: can(g.user, "capacity.edit"), override: can(g.user, "capacity.override"), snapshot: can(g.user, "capacity.snapshot") && !g.ctx.restricted };
    const squad = squadFrom(q);
    if (!q.has("squad")) return json({ squads, capabilities: caps, restricted: g.ctx.restricted });
    // squad=__all__: every squad this viewer may list, each computed with the viewer's own scope. It widens nothing.
    if (squad === ALL_SQUADS) {
      const period = periodFrom(q);
      if ("status" in period) return period;
      return json({ squads, capabilities: caps, all: await loadAllSquadsCapacity(g.ctx, period.start, period.end) });
    }
    // A squad the viewer cannot see is indistinguishable from one that does not exist.
    if (!squad || !squads.includes(squad)) return json({ message: "Squad not found." }, 404);
    const period = periodFrom(q);
    if ("status" in period) return period;
    const view = await loadSquadCapacity(g.ctx, squad, period.start, period.end, { includeDays: q.get("days") === "1" });
    return json({ squads, capabilities: caps, view });
  } catch (e) {
    return failure(e, "load capacity");
  }
}
