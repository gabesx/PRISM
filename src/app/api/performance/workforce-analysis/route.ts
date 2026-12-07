import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, gate, json } from "@/lib/capacity/gate";
import { computeWorkforce } from "@/lib/workforce/load";
import { paramsFromQuery } from "@/lib/workforce/params";

export const dynamic = "force-dynamic";

/**
 * Workforce Analysis: team capacity, committed demand, gap, role coverage and (with individual access) per-person aggregates for a period.
 * Read-only. Reuses the capacity authorization gate (lib/capacity/gate.ts): capability capacity.view_squad, the capacity feature switch, then the viewer's
 * visibility scope, applied inside the queries.
 */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  const parsed = paramsFromQuery(req.nextUrl.searchParams);
  if (!parsed.ok) return json({ message: parsed.message }, 422);
  try {
    const { view } = await computeWorkforce(g.ctx, parsed.params);
    return json({ view, capabilities: { individual: view.individualAccess, scenarios: can(g.user, "workforce.scenario") } });
  } catch (e) {
    return failure(e, "load workforce analysis");
  }
}
