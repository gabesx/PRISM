import { NextRequest } from "next/server";
import { failure, gate, json, readBody } from "@/lib/capacity/gate";
import { loadRiskConfig, saveRiskConfig } from "@/lib/risks/run";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await gate("risks", "risks.view");
  if (!g.ok) return g.response;
  try {
    return json({ config: await loadRiskConfig() });
  } catch (e) {
    return failure(e, "load the risk settings");
  }
}

/** Administrators only (manage_settings). Rules stay OFF until switched on here; saving is audited with before and after. */
export async function PUT(req: NextRequest) {
  const g = await gate("risks", "risks.view");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  try {
    const r = await saveRiskConfig(g.user, b);
    return r.ok ? json({ config: r.config }) : json({ message: r.message }, r.status);
  } catch (e) {
    return failure(e, "save the risk settings");
  }
}
