import { NextRequest } from "next/server";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { failure } from "@/lib/delivery/sources/http";
import { loadIncidents } from "@/lib/delivery/sources/load";
import { readEnvironmentConfig } from "@/lib/delivery/sources/store";
import { parsePage } from "@/lib/delivery/sources/validate";

export const dynamic = "force-dynamic";

/** Incidents visible to the viewer with their links and time-window candidates (never qualifying). There is no incident import. */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const p = parsePage(req.nextUrl.searchParams);
  if ("error" in p) return json({ message: p.error }, 422);
  try {
    return json({ ...(await loadIncidents(g.scope, p, await readEnvironmentConfig())) });
  } catch (e) {
    return failure(e, "load incidents");
  }
}
