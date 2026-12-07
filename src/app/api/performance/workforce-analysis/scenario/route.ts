import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, forbidden, gate, json, readBody } from "@/lib/capacity/gate";
import { runWorkforceScenario } from "@/lib/workforce/load";
import { parseScenarioOps } from "@/lib/workforce/analysis";
import { parseWorkforceParams } from "@/lib/workforce/params";

export const dynamic = "force-dynamic";

/**
 * Hypothetical what-if over the Workforce Analysis. POST only because the list of changes is a body; it is a READ: nothing is stored, no table or setting is
 * written, and the live source records are never changed. Needs capability workforce.scenario (managers by default; authorised planning leads by per-user grant `workforce_scenario`) on top of the capacity gate. Supervisors do not hold it by default. Moving a person between teams names a
 * person, so it additionally needs capacity.view_individual.
 */
export async function POST(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  if (!can(g.user, "workforce.scenario")) return forbidden();
  const body = await readBody(req);
  if (!body) return json({ message: "Send a JSON object." }, 422);
  const parsed = parseWorkforceParams({ start: body.start, end: body.end, teams: body.teams, roles: body.roles, granularity: "auto" });
  if (!parsed.ok) return json({ message: parsed.message }, 422);
  const ops = parseScenarioOps(body.ops);
  if (!ops.ok) return json({ message: ops.message }, 422);
  if (ops.ops.some((o) => o.type === "move_person") && !can(g.user, "capacity.view_individual")) return json({ message: "Moving a named person needs individual access." }, 403);
  try {
    return json({ ...(await runWorkforceScenario(g.ctx, parsed.params, ops.ops)) });
  } catch (e) {
    return failure(e, "run the workforce scenario");
  }
}
