import { NextRequest } from "next/server";
import { can } from "@/lib/capacity/access";
import { organisationPlanningContext } from "@/lib/capacity/load";
import { countByStatus, recordEvaluationFinished, recordEvaluationStarted } from "@/lib/risks/systemEvaluation";
import { failure, gate, json, readBody } from "@/lib/capacity/gate";
import { asOfOrToday, evaluateSquads, loadRiskConfig } from "@/lib/risks/run";
import { persistFindings, RiskError } from "@/lib/risks/store";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Explicit action only (nothing schedules it). Evaluation never sends a notification. body { persist?: boolean, asOf? }:
 *  - persist absent/false: a read-only PREVIEW of the squads the viewer may see (unchanged).
 *  - persist=true needs risks.manage and is an audited ORGANISATION-WIDE system evaluation: it is computed over everyone whatever the initiator's own
 *    visibility, and it raises/updates/resolves the stored records. A restricted initiator receives COUNTS only, never findings, and does not gain read
 *    access: stored records stay readable only by viewers who can see everyone (store.need).
 */
export async function POST(req: NextRequest) {
  const g = await gate("risks", "risks.view");
  if (!g.ok) return g.response;
  const b = (await readBody(req)) ?? {};
  try {
    const config = await loadRiskConfig();
    const asOf = asOfOrToday(b.asOf);
    const enabledRules = Object.values(config.rules).filter((r) => r.enabled).length;
    if (b.persist === true) {
      if (!can(g.user, "risks.manage")) return json({ message: "Forbidden." }, 403);
      const audit = { userId: g.user.id, category: "planning" as const, kind: "risks" as const, initiatorRestricted: g.ctx.restricted, asOf: String(asOf), enabledRules: Object.entries(config.rules).filter(([, r]) => r.enabled).map(([id]) => id), config };
      await recordEvaluationStarted(audit); // fail closed: no audit row, no evaluation
      const orgFindings = await evaluateSquads(await organisationPlanningContext(g.user), config, asOf);
      const result = await persistFindings({ user: g.user, restricted: false }, orgFindings);
      const evaluated = countByStatus(orgFindings);
      await recordEvaluationFinished(audit, evaluated, result);
      return json({ persisted: result, enabledRules, scope: "organisation", evaluated, ...(g.ctx.restricted ? {} : { findings: orgFindings }) });
    }
    const findings = await evaluateSquads(g.ctx, config, asOf);
    return json({ findings, persisted: null, preview: true, enabledRules, restricted: g.ctx.restricted });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "evaluate risks");
  }
}
