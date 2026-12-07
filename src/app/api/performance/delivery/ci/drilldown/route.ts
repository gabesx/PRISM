import { NextRequest } from "next/server";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { filtersFrom, pagingFrom, resolveRepositories } from "@/lib/delivery/prflow/params";
import { loadCiAttempts } from "@/lib/delivery/cicd/load";
import { CI_DRILL_KINDS, selectRuns, toCiRow, type CiDrillKind } from "@/lib/delivery/cicd/drilldown";
import { paginate } from "@/lib/delivery/prflow/drilldown";

export const dynamic = "force-dynamic";

/** Paginated pipeline-run evidence (needs delivery.view_evidence). ?kind=failures|slow|retries|all, optional ?workflow=, plus the summary filters and ?page&pageSize (max 100). */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const f = filtersFrom(q);
  if ("status" in f) return f;
  const kind = (q.get("kind") ?? "failures") as CiDrillKind;
  if (!CI_DRILL_KINDS.includes(kind)) return json({ message: `kind must be one of ${CI_DRILL_KINDS.join(", ")}.` }, 422);
  const workflow = (q.get("workflow") ?? "").trim();
  if (workflow.length > 200 || /[\u0000-\u001f]/.test(workflow)) return json({ message: "The workflow filter is not valid." }, 422);
  try {
    const resolved = await resolveRepositories(g.scope, f);
    if (resolved.notFound) return json({ message: "Repository not found." }, 404);
    const { attempts, truncated } = await loadCiAttempts(g.scope, resolved, f, new Date(), workflow || null);
    const { page, pageSize } = pagingFrom(q);
    return json({ kind, ...paginate(selectRuns(attempts, kind).map(toCiRow), page, pageSize), truncated });
  } catch (e) {
    console.error("load CI drilldown failed:", e);
    return json({ message: "Could not load pipeline runs." }, 500);
  }
}
