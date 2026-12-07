import { NextRequest } from "next/server";
import { json, pageFrom, qualityGate } from "@/lib/quality/gate";
import { analyseDefects } from "@/lib/quality/defects/engine";
import { DEFECT_DRILL_KINDS, PATTERN_KINDS, paginate, selectDefects, toRow, type DefectDrillKind } from "@/lib/quality/defects/drilldown";
import { resolveDefectView } from "@/lib/quality/defects/view";

export const dynamic = "force-dynamic";

/** Paginated defect evidence rows (needs quality.view_evidence; the assignee appears only here). ?kind=list|aging|reopened|escapes|suggestions|patterns, ?critical=1 (aging), ?patternKind=epic|service|label&patternValue=, plus the summary filters and ?page&pageSize (max 100). */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const kind = (q.get("kind") ?? "list") as DefectDrillKind;
  if (!DEFECT_DRILL_KINDS.includes(kind)) return json({ message: `kind must be one of ${DEFECT_DRILL_KINDS.join(", ")}.` }, 422);
  const paging = pageFrom(q);
  if ("status" in paging) return paging;
  const patternKind = q.get("patternKind");
  if (patternKind !== null && !(PATTERN_KINDS as readonly string[]).includes(patternKind)) return json({ message: `patternKind must be one of ${PATTERN_KINDS.join(", ")}.` }, 422);
  const patternValue = (q.get("patternValue") ?? "").slice(0, 200);
  try {
    const v = await resolveDefectView(g, q);
    if ("status" in v) return v;
    const { analyses } = analyseDefects(v.input);
    const picked = selectDefects(analyses, kind, {
      critical: q.get("critical") === "1", patternKind: patternKind as (typeof PATTERN_KINDS)[number] | null, patternValue: patternValue || null, patternMin: v.input.params?.patternMin,
    });
    return json({ kind, ...paginate(picked.map(toRow), paging.page, paging.pageSize), truncated: v.input.truncated === true, hiddenEvidence: v.input.hiddenEvidence === true, asOf: v.input.asOf.toISOString() });
  } catch (e) {
    console.error("load defect drilldown failed:", e);
    return json({ message: "Could not load defects." }, 500);
  }
}
