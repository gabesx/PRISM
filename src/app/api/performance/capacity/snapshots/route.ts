import { NextRequest } from "next/server";
import { failure, gate, json, periodFrom, readBody, squadFrom } from "@/lib/capacity/gate";
import { listSnapshots, listSquads, saveSnapshot } from "@/lib/capacity/load";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  try {
    const squad = squadFrom(req.nextUrl.searchParams);
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    return json({ snapshots: await listSnapshots(g.ctx, squad) });
  } catch (e) {
    return failure(e, "load snapshots");
  }
}

/** Save the current result for a squad and period. Explicit action only (no schedule runs this). Unrestricted viewers only. */
export async function POST(req: NextRequest) {
  const g = await gate("capacity", "capacity.snapshot");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const params = new URLSearchParams({ start: String(body.start ?? ""), end: String(body.end ?? "") });
  const squad = squadFrom(new URLSearchParams({ squad: String(body.squad ?? "") }));
  const period = periodFrom(params);
  if ("status" in period) return period;
  try {
    if (!squad || !(await listSquads(g.ctx)).includes(squad)) return json({ message: "Squad not found." }, 404);
    return json(await saveSnapshot(g.ctx, squad, period.start, period.end));
  } catch (e) {
    return failure(e, "save the snapshot");
  }
}
