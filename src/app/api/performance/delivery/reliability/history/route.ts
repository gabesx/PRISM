import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { deliveryRiskHistory, RiskError } from "@/lib/delivery/rules/store";

export const dynamic = "force-dynamic";

/** Lifecycle history of one stored delivery risk. Needs delivery.view_evidence; unrestricted viewers only. */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.view_evidence");
  if (!g.ok) return g.response;
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id < 1) return json({ message: "Invalid request." }, 400);
  try {
    return json({ history: await deliveryRiskHistory(g.user, g.scope, id) });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "load the risk history");
  }
}
