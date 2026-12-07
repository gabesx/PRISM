import { NextRequest } from "next/server";
import { failure, gate, json } from "@/lib/capacity/gate";
import { riskHistory, RiskError } from "@/lib/risks/store";

export const dynamic = "force-dynamic";

/** The audit trail of one stored risk: raised, severity changes, acknowledged, dismissed (with reason), resolved, reopened, and by whom. */
export async function GET(req: NextRequest) {
  const g = await gate("risks", "risks.view");
  if (!g.ok) return g.response;
  const raw = req.nextUrl.searchParams.get("id") ?? "";
  if (!/^\d{1,9}$/.test(raw)) return json({ message: "id is required." }, 422);
  try {
    return json({ events: await riskHistory({ user: g.user, restricted: g.ctx.restricted }, Number(raw)) });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "load risk history");
  }
}
