import { NextRequest } from "next/server";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { filtersFrom, pagingFrom, resolveRepositories } from "@/lib/delivery/prflow/params";
import { loadPrAnalyses } from "@/lib/delivery/prflow/load";
import { paginate, PR_DRILL_KINDS, selectPrs, toRow, type PrDrillKind } from "@/lib/delivery/prflow/drilldown";

export const dynamic = "force-dynamic";

/** Paginated PR evidence rows (needs delivery.view_evidence). ?kind=awaiting|open|opened|merged|abandoned plus the summary filters and ?page&pageSize (max 100). */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const f = filtersFrom(q);
  if ("status" in f) return f;
  const kind = (q.get("kind") ?? "awaiting") as PrDrillKind;
  if (!PR_DRILL_KINDS.includes(kind)) return json({ message: `kind must be one of ${PR_DRILL_KINDS.join(", ")}.` }, 422);
  try {
    const resolved = await resolveRepositories(g.scope, f);
    if (resolved.notFound) return json({ message: "Repository not found." }, 404);
    const asOf = new Date();
    const { analyses, truncated } = await loadPrAnalyses(g.scope, resolved, f, asOf);
    const { page, pageSize } = pagingFrom(q);
    const p = paginate(selectPrs(analyses, kind, f.range, asOf).map((a) => toRow(a, g.scope)), page, pageSize);
    return json({ kind, ...p, truncated, asOf: asOf.toISOString() });
  } catch (e) {
    console.error("load PR drilldown failed:", e);
    return json({ message: "Could not load pull requests." }, 500);
  }
}
