import { NextRequest } from "next/server";
import { can } from "@/lib/quality/access";
import { json, qualityGate } from "@/lib/quality/gate";
import { summarizeDefects } from "@/lib/quality/defects/engine";
import { resolveDefectView } from "@/lib/quality/defects/view";

export const dynamic = "force-dynamic";

/**
 * Defect & escape intelligence summary (aggregates only), over the defects the viewer may see:
 * ?from&to (YYYY-MM-DD, max 366 days), ?project=<KEY>, ?squad=<name>, ?release=<id>, ?patternMin=2..50.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view");
  if (!g.ok) return g.response;
  try {
    const v = await resolveDefectView(g, req.nextUrl.searchParams);
    if ("status" in v) return v;
    return json({
      summary: summarizeDefects(v.input), options: v.options, restricted: g.scope.restricted,
      capabilities: { evidence: can(g.user, "quality.view_evidence"), classify: can(g.user, "quality.classify") },
    });
  } catch (e) {
    console.error("load defect intelligence failed:", e);
    return json({ message: "Could not load defect intelligence." }, 500);
  }
}
