import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { can } from "@/lib/delivery/access";
import { deliveryGate, json, readBody } from "@/lib/delivery/gate";
import { bottleneckDistribution, evaluateDeliveryRules } from "@/lib/delivery/rules/engine";
import { loadRuleInputs } from "@/lib/delivery/rules/load";
import { loadDeliveryConfig, persistDeliveryFindings, RiskError } from "@/lib/delivery/rules/store";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Evaluate the ENABLED rules for the repositories the viewer may see. Explicit action only (nothing schedules it; no notification is sent).
 * body { persist?: boolean }: persist=true needs delivery.manage_risks AND a viewer who can see everyone; anything else is a read-only preview that
 * writes nothing.
 */
export async function POST(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.view");
  if (!g.ok) return g.response;
  const b = (await readBody(req)) ?? {};
  try {
    if (b.persist === true && (!can(g.user, "delivery.manage_risks") || g.scope.restricted)) return json({ message: g.scope.restricted ? "Stored risks are available only to viewers who can see everyone. A live preview is shown instead." : "Forbidden." }, 403);
    const config = await loadDeliveryConfig();
    const asOf = new Date();
    const findings = evaluateDeliveryRules(await loadRuleInputs(g.scope, config, asOf), config, asOf);
    const evidence = can(g.user, "delivery.view_evidence");
    const shown = evidence ? findings : findings.map((f) => ({ ...f, evidence: { issueKeys: [], facts: {} } }));
    const enabledRules = Object.values(config.rules).filter((r) => r.enabled).length;
    const bottlenecks = bottleneckDistribution(findings.map((f) => ({ ruleId: f.ruleId, repository: f.scope.name, status: f.status })));
    if (b.persist === true) {
      const persisted = await persistDeliveryFindings(g.user, g.scope, findings, asOf);
      return json({ findings: shown, bottlenecks, persisted, enabledRules });
    }
    return json({ findings: shown, bottlenecks, persisted: null, preview: true, enabledRules, restricted: g.scope.restricted });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "evaluate the delivery rules");
  }
}
