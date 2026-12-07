import { NextRequest } from "next/server";
import { json, pageFrom, qualityGate } from "@/lib/quality/gate";
import { qualityScope } from "@/lib/quality/scope";
import { analyse, BUCKET_FILTERS, DRILL_KINDS, paginate, selectRequirements, type DrillKind } from "@/lib/quality/testcoverage/engine";
import { filterOutsideOptions, loadCoverageInput, loadOptions } from "@/lib/quality/testcoverage/load";
import { filtersFrom } from "@/lib/quality/testcoverage/params";
import { analyseTcmsRequirements, failureMessage, OUTCOMES, TCMS_PAST_AS_OF } from "@/lib/quality/testcoverage/tcmsEvidence";
import { loadTcmsEvidence } from "@/lib/integrations/tcms/evidence";

export const dynamic = "force-dynamic";

const EXEC_STATES = ["planned", "executed", "unknown"];

/**
 * Paginated evidence rows (needs quality.view_evidence). ?kind=requirements|untested|executions|defects-found|snapshots|tcms-requirements, ?bucket=no_evidence|planned_only|executed
 * (requirements; for executions the execution state planned|executed|unknown; for tcms-requirements the TCMS outcome), the summary filters, and ?page&pageSize (max 100).
 * Totals are computed after visibility and filters, so they equal the summary's bucket counts.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const now = new Date();
  const f = filtersFrom(q, now);
  if ("status" in f) return f;
  const p = pageFrom(q);
  if ("status" in p) return p;
  const kind = (q.get("kind") ?? "requirements") as DrillKind;
  if (!DRILL_KINDS.includes(kind)) return json({ message: `kind must be one of ${DRILL_KINDS.join(", ")}.` }, 422);
  const bucket = q.get("bucket") || null;
  if (bucket && !(kind === "executions" ? EXEC_STATES : kind === "tcms-requirements" ? OUTCOMES : BUCKET_FILTERS).includes(bucket)) return json({ message: "bucket is not valid for this kind." }, 422);
  try {
    if (filterOutsideOptions(f, await loadOptions(g.scope, f.project))) return json({ message: "Not found." }, 404);
    const pastAsOf = !!q.get("asOf") && f.asOf.getTime() < now.getTime(); // TCMS only knows now
    const scope = await qualityScope(g.user, { project: f.project, squad: f.squad });
    const [tcms, loaded] = await Promise.all([kind === "tcms-requirements" && !pastAsOf ? loadTcmsEvidence() : Promise.resolve(null), loadCoverageInput(scope, f, true, now)]);
    if (f.release !== null && !loaded.release) return json({ message: "Release not found." }, 404);
    const a = analyse(loaded.input);
    const truncated = a.summary.truncated;
    if (kind === "tcms-requirements") {
      // Only the requirements this viewer may see ever reach the TCMS match, so no TCMS row can name an issue outside their scope.
      const unavailable = a.summary.requirements.state === "unavailable" ? a.summary.requirements.reason : pastAsOf ? TCMS_PAST_AS_OF : tcms && !tcms.ok ? failureMessage(tcms.reason) : null;
      const rows = unavailable || !tcms || !tcms.ok ? [] : analyseTcmsRequirements(a.rows, tcms.snapshot).rows.filter((r) => !bucket || r.outcome === bucket);
      return json({ kind, bucket, unavailable, truncated, ...paginate<unknown>(rows, p.page, p.pageSize) });
    }
    if (kind === "snapshots") {
      const restricted = loaded.input.snapshots.restricted;
      return json({ kind, bucket: null, restricted, truncated, ...paginate(a.snapshotRows, p.page, p.pageSize) });
    }
    const unavailable = kind !== "defects-found" && a.summary.requirements.state === "unavailable" ? a.summary.requirements.reason : null;
    const rows =
      kind === "requirements" ? selectRequirements(a, bucket)
      : kind === "untested" ? selectRequirements(a, "no_evidence")
      : kind === "executions" ? a.executionRefs.filter((r) => !bucket || r.state === bucket)
      : a.defectRows;
    return json({ kind, bucket: kind === "untested" ? "no_evidence" : bucket, unavailable, truncated, ...paginate<unknown>(unavailable ? [] : rows, p.page, p.pageSize) });
  } catch (e) {
    console.error("load test coverage drilldown failed:", e);
    return json({ message: "Could not load test coverage rows." }, 500);
  }
}
