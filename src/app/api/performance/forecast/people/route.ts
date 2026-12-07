import { NextRequest } from "next/server";
import { failure, gate, json, squadFrom } from "@/lib/capacity/gate";
import { listSquads } from "@/lib/capacity/load";
import { searchPeople } from "@/lib/forecast/run";

export const dynamic = "force-dynamic";

/**
 * People picker for the scenario builder. ?q= (name or email substring, case-insensitive; may be empty) and ?squad= (limits to that squad's people).
 * Same gate as the forecast. At most 20 results; each is { id, name, squad } only, and only people the viewer may see.
 */
export async function GET(req: NextRequest) {
  const g = await gate("forecast", "forecast.run");
  if (!g.ok) return g.response;
  try {
    const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
    const squadParam = req.nextUrl.searchParams.get("squad");
    const squad = squadParam ? squadFrom(req.nextUrl.searchParams) : null;
    if (squadParam && (!squad || !(await listSquads(g.ctx)).includes(squad))) return json({ message: "Squad not found." }, 404);
    return json({ people: await searchPeople(g.ctx, { q, squad }) });
  } catch (e) {
    return failure(e, "search people");
  }
}
