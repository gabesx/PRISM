import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { failure, gate, json, readBody } from "@/lib/capacity/gate";
import { RISK_RULES, UNSUPPORTED_RISK_RULES } from "@/lib/risks/engine";
import { loadRiskConfig } from "@/lib/risks/run";
import * as store from "@/lib/risks/store";

export const dynamic = "force-dynamic";
const csv = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10) : undefined);

function fail(e: unknown, what: string) {
  return e instanceof store.RiskError ? json({ message: e.message }, e.status) : failure(e, what);
}

/**
 * The stored risks (and the rule catalogue with this installation's settings). Reading is cheap and never evaluates anything. Viewers who cannot see
 * everyone get no stored records (they describe whole squads); they can run a live preview through POST /evaluate instead.
 */
export async function GET(req: NextRequest) {
  const g = await gate("risks", "risks.view");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  try {
    const config = await loadRiskConfig();
    const rules = Object.values(RISK_RULES).map((r) => ({ ...r, config: config.rules[r.id] }));
    const caps = { manage: can(g.user, "risks.manage") && !g.ctx.restricted, configure: g.user.role === "admin" };
    const actor = { user: g.user, restricted: g.ctx.restricted };
    if (g.ctx.restricted) return json({ risks: [], distribution: [], rules, unsupported: UNSUPPORTED_RISK_RULES, restricted: true, capabilities: caps, note: "Stored risks describe whole squads. Run a live preview to see risks computed from the people you can see." });
    const risks = await store.listRisks(actor, { severity: csv(q.get("severity")), status: csv(q.get("status")), squad: q.get("squad") ?? undefined, includeResolved: q.get("resolved") === "1" });
    return json({ risks, distribution: await store.riskDistribution(actor), rules, unsupported: UNSUPPORTED_RISK_RULES, restricted: false, capabilities: caps });
  } catch (e) {
    return fail(e, "load risks");
  }
}

/** body: { action: acknowledge | dismiss | resolve | reopen, id, version, reason?, note? } */
export async function PATCH(req: NextRequest) {
  const g = await gate("risks", "risks.manage");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b || !Number.isInteger(b.id) || !Number.isInteger(b.version)) return json({ message: "Invalid request." }, 400);
  const a = { user: g.user, restricted: g.ctx.restricted };
  const id = b.id as number, version = b.version as number;
  try {
    switch (b.action) {
      case "acknowledge": return json({ risk: await store.acknowledgeRisk(a, id, version, typeof b.note === "string" ? b.note : null) });
      case "dismiss": return json({ risk: await store.dismissRisk(a, id, version, typeof b.reason === "string" ? b.reason : "") });
      case "resolve": return json({ risk: await store.resolveRisk(a, id, version, typeof b.note === "string" ? b.note : null) });
      case "reopen": return json({ risk: await store.reopenRisk(a, id, version) });
      default: return json({ message: "Unknown action." }, 422);
    }
  } catch (e) {
    return fail(e, "change the risk");
  }
}
