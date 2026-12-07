import { NextRequest } from "next/server";
import { failure, gate, json, readBody, squadFrom } from "@/lib/capacity/gate";
import { listSquads } from "@/lib/capacity/load";
import { deleteScenario, listScenarios, saveScenario, ScenarioError } from "@/lib/forecast/run";
import { parseOps } from "@/lib/forecast/scenario";

export const dynamic = "force-dynamic";
const fail = (e: unknown, what: string) => (e instanceof ScenarioError ? json({ message: e.message }, e.status) : failure(e, what));

export async function GET(req: NextRequest) {
  const g = await gate("forecast", "forecast.run");
  if (!g.ok) return g.response;
  try {
    const squad = squadFrom(req.nextUrl.searchParams);
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    return json({ scenarios: await listScenarios(g.ctx, squad) });
  } catch (e) {
    return fail(e, "load scenarios");
  }
}

/** Explicitly save a scenario (its operations only; no planning record is touched). */
export async function POST(req: NextRequest) {
  const g = await gate("forecast", "forecast.save_scenario");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const squad = squadFrom(new URLSearchParams({ squad: String(body.squad ?? "") }));
  const ops = parseOps(body.ops);
  if (!ops.ok) return json({ message: ops.message }, 422);
  if (typeof body.name !== "string") return json({ message: "name is required." }, 422);
  try {
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    return json({ scenario: await saveScenario(g.ctx, { squad, name: body.name, target: body.target, ops: ops.ops }) }, 201);
  } catch (e) {
    return fail(e, "save the scenario");
  }
}

export async function DELETE(req: NextRequest) {
  const g = await gate("forecast", "forecast.save_scenario");
  if (!g.ok) return g.response;
  const raw = req.nextUrl.searchParams.get("id") ?? "";
  if (!/^\d{1,9}$/.test(raw)) return json({ message: "id is required." }, 422);
  try {
    await deleteScenario(g.ctx, Number(raw));
    return json({});
  } catch (e) {
    return fail(e, "delete the scenario");
  }
}
