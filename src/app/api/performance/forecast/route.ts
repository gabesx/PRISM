import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, gate, json, readBody, squadFrom } from "@/lib/capacity/gate";
import { isYmd } from "@/lib/capacity/calc";
import { listSquads } from "@/lib/capacity/load";
import { forecastSquad } from "@/lib/forecast/run";
import { parseOps } from "@/lib/forecast/scenario";

export const dynamic = "force-dynamic";

/** Squads the viewer may forecast, and what they may do. */
export async function GET() {
  const g = await gate("forecast", "forecast.run");
  if (!g.ok) return g.response;
  try {
    return json({ squads: await listSquads(g.ctx), capabilities: { saveScenario: can(g.user, "forecast.save_scenario"), individual: can(g.user, "capacity.view_individual") }, restricted: g.ctx.restricted });
  } catch (e) {
    return failure(e, "load forecast options");
  }
}

/**
 * Run a forecast (and optionally a what-if scenario). POST because the scenario is a body, but it is READ-ONLY: it writes nothing.
 * body: { squad, sprintId? | start,end, demandPoints?, ops?, asOf? }. asOf pins the date so a forecast can be reproduced.
 */
export async function POST(req: NextRequest) {
  const g = await gate("forecast", "forecast.run");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const squad = squadFrom(new URLSearchParams({ squad: String(body.squad ?? "") }));
  const ops = body.ops === undefined ? { ok: true as const, ops: [] } : parseOps(body.ops);
  if (!ops.ok) return json({ message: ops.message }, 422);
  const dateOr = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : isYmd(v) ? v : null);
  const [start, end, asOf] = [dateOr(body.start), dateOr(body.end), dateOr(body.asOf)];
  if (start === null || end === null || asOf === null) return json({ message: "Dates must be YYYY-MM-DD." }, 422);
  const sprintId = body.sprintId == null ? null : Number.isInteger(body.sprintId) && (body.sprintId as number) > 0 ? (body.sprintId as number) : NaN;
  if (Number.isNaN(sprintId)) return json({ message: "sprintId is not valid." }, 422);
  const demand = body.demandPoints == null ? null : typeof body.demandPoints === "number" && Number.isFinite(body.demandPoints) && body.demandPoints >= 0 && body.demandPoints <= 1_000_000 ? body.demandPoints : NaN;
  if (Number.isNaN(demand)) return json({ message: "demandPoints must be 0 or more." }, 422);
  try {
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    // A scenario that names a person the viewer cannot see is refused as if that person did not exist.
    for (const op of ops.ops) if ("jiraUserId" in op && g.ctx.visibleIds !== null && !g.ctx.visibleIds.includes(op.jiraUserId)) return json({ message: "Person not found." }, 404);
    return json({ forecast: await forecastSquad(g.ctx, { squad, asOf, sprintId, start, end, demandPoints: demand, ops: ops.ops }) });
  } catch (e) {
    return failure(e, "run the forecast");
  }
}
