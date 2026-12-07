import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { can } from "@/lib/quality/access";
import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { evaluateQualityRules, summarizeFindings } from "@/lib/quality/rules/engine";
import { loadRuleInputs } from "@/lib/quality/rules/load";
import { loadQualityConfig, persistQualityFindings, RiskError } from "@/lib/quality/rules/store";
import { organisationQualityScope } from "@/lib/quality/scope";
import { countByStatus, recordEvaluationFinished, recordEvaluationStarted } from "@/lib/risks/systemEvaluation";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Evaluate the ENABLED quality rules for the releases the viewer may see (at most 50: unreleased ones and those released in the last 90 days). Explicit
 * action only (nothing schedules it; no notification is sent). body { persist?: boolean }: persist absent/false is a read-only PREVIEW over what the viewer
 * may see (unchanged). persist=true needs quality.manage_risks and is an audited ORGANISATION-WIDE system evaluation over all releases and all evidence,
 * whatever the initiator's own visibility; a restricted initiator receives counts only, never findings or evidence, and gains no read access (stored
 * records stay readable only by viewers who can see everyone).
 */
export async function POST(req: NextRequest) {
  const g = await qualityGate("release", "quality.view");
  if (!g.ok) return g.response;
  const b = (await readBody(req)) ?? {};
  try {
    const config = await loadQualityConfig();
    if (b.persist === true) {
      if (!can(g.user, "quality.manage_risks")) return json({ message: "Forbidden." }, 403);
      const asOf = new Date();
      const audit = { userId: g.user.id, category: "quality" as const, kind: "quality_risks" as const, initiatorRestricted: g.scope.restricted, asOf: asOf.toISOString().slice(0, 10), enabledRules: Object.entries(config.rules).filter(([, r]) => r.enabled).map(([id]) => id), config };
      await recordEvaluationStarted(audit); // fail closed: no audit row, no evaluation
      const orgScope = organisationQualityScope(); // built only here, after the capability check; never used to render anything for the caller
      const inputs = await loadRuleInputs(orgScope, config, asOf);
      const orgFindings = evaluateQualityRules(inputs, config, asOf);
      const persisted = await persistQualityFindings(g.user, orgScope, orgFindings, asOf);
      const evaluated = countByStatus(orgFindings);
      await recordEvaluationFinished(audit, evaluated, persisted);
      const base = { persisted, scope: "organisation", evaluated, summary: summarizeFindings(config, orgFindings), truncated: inputs.truncated, releasesEvaluated: inputs.releases.length };
      // a restricted initiator receives counts only: no findings, no evidence, no release names
      return json(g.scope.restricted ? base : { ...base, findings: can(g.user, "quality.view_evidence") ? orgFindings : orgFindings.map((f) => ({ ...f, evidence: { issueKeys: [], facts: f.evidence.facts } })) });
    }
    const asOf = new Date();
    const inputs = await loadRuleInputs(g.scope, config, asOf);
    const findings = evaluateQualityRules(inputs, config, asOf);
    const shown = can(g.user, "quality.view_evidence") ? findings : findings.map((f) => ({ ...f, evidence: { issueKeys: [], facts: f.evidence.facts } }));
    const summary = summarizeFindings(config, findings);
    return json({ findings: shown, summary, truncated: inputs.truncated, releasesEvaluated: inputs.releases.length, persisted: null, preview: true, restricted: g.scope.restricted });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "evaluate the quality rules");
  }
}
