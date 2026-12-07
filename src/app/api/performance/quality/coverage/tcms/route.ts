import { NextRequest } from "next/server";
import { can } from "@/lib/quality/access";
import { json, qualityGate } from "@/lib/quality/gate";
import { qualityScope } from "@/lib/quality/scope";
import { analyse } from "@/lib/quality/testcoverage/engine";
import { filterOutsideOptions, loadCoverageInput, loadOptions } from "@/lib/quality/testcoverage/load";
import { filtersFrom } from "@/lib/quality/testcoverage/params";
import { buildTcmsSection, TCMS_PAST_AS_OF } from "@/lib/quality/testcoverage/tcmsEvidence";
import { loadTcmsEvidence } from "@/lib/integrations/tcms/evidence";

export const dynamic = "force-dynamic";

/**
 * The TCMS section of Test Coverage: requirements matched to TCMS test cases and their latest results, plus TCMS's own execution progress. Aggregates only.
 * Takes the summary filters, and ?refresh=1 to rebuild the cached TCMS copy (needs quality.view_evidence; honoured at most once a minute).
 *
 * Separate from the summary on purpose: TCMS is another system, so a slow or absent TCMS must never delay or break the Jira-based figures, and the page
 * shows this part with its own loading and error state. TCMS data is not viewer-specific; it only ever reaches a viewer joined to requirements that
 * viewer is allowed to see, and the TCMS-wide progress figures are for unrestricted viewers only.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view");
  if (!g.ok) return g.response;
  const now = new Date();
  const f = filtersFrom(req.nextUrl.searchParams, now);
  if ("status" in f) return f;
  const evidence = can(g.user, "quality.view_evidence");
  try {
    const options = await loadOptions(g.scope, f.project);
    if (filterOutsideOptions(f, options)) return json({ message: "Not found." }, 404);
    const scope = await qualityScope(g.user, { project: f.project, squad: f.squad });
    // TCMS only knows now: for a past as-of date it is not read and not shown (see TCMS_PAST_AS_OF).
    const pastAsOf = !!req.nextUrl.searchParams.get("asOf") && f.asOf.getTime() < now.getTime();
    // TCMS and Jira are read at the same time; TCMS's wait is bounded inside loadTcmsEvidence.
    const [tcms, loaded] = await Promise.all([
      pastAsOf ? Promise.resolve(null) : loadTcmsEvidence({ refresh: evidence && req.nextUrl.searchParams.get("refresh") === "1" }),
      loadCoverageInput(scope, f, evidence, now),
    ]);
    if (f.release !== null && !loaded.release) return json({ message: "Release not found." }, 404);
    const a = analyse(loaded.input);
    const section = buildTcmsSection({ rows: a.rows, load: tcms, reportsVisible: scope.reportsVisible, canRefresh: evidence, requirementsReason: a.summary.requirements.state === "unavailable" ? a.summary.requirements.reason : null, notShown: pastAsOf ? TCMS_PAST_AS_OF : undefined });
    return json({ tcms: section, truncated: a.summary.truncated });
  } catch (e) {
    console.error("load test coverage TCMS section failed:", e);
    return json({ message: "Could not load the TCMS section." }, 500);
  }
}
