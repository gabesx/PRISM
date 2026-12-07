import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { json, pageFrom, qualityGate } from "@/lib/quality/gate";
import { listReadinessSnapshots, SnapshotError } from "@/lib/quality/release/snapshots";
import { loadVisibleRelease } from "@/lib/quality/release/load";
import { qualityRiskHistory, releaseRiskTimeline, RiskError } from "@/lib/quality/rules/store";

export const dynamic = "force-dynamic";

/**
 * History for the Release Quality page. ?id=<risk id> returns the lifecycle events of one stored quality risk; ?release=<jira version id> returns every
 * stored risk of that release over time (resolved ones included) and its saved readiness snapshots (paginated). quality.view_evidence; stored risks
 * and snapshots are for unrestricted viewers only.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("release", "quality.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  try {
    if (q.get("id") !== null) {
      const id = Number(q.get("id"));
      if (!Number.isInteger(id) || id < 1) return json({ message: "Invalid request." }, 400);
      return json({ history: await qualityRiskHistory(g.user, g.scope, id) });
    }
    const raw = q.get("release") ?? "";
    if (!/^\d{1,9}$/.test(raw)) return json({ message: "release must be a release id." }, 422);
    const page = pageFrom(q);
    if ("status" in page) return page;
    const id = Number(raw);
    if (!(await loadVisibleRelease(g.scope, id))) return json({ message: "Release not found." }, 404);
    const [risks, snapshots] = await Promise.all([releaseRiskTimeline(g.user, g.scope, id), listReadinessSnapshots(g.user, g.scope, id, page.page, page.pageSize)]);
    return json({ risks, snapshots });
  } catch (e) {
    if (e instanceof RiskError || e instanceof SnapshotError) return json({ message: e.message }, e.status);
    return failure(e, "load the release history");
  }
}
