import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { cleanProject, loadFilterOptions, loadSprintList, loadSprintReport, loadSprintTrend, scopeFor, type Filters } from "@/lib/performance/sprintAnalytics/load";

export const dynamic = "force-dynamic";

const INT = /^\d{1,9}$/;
const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Sprint analytics. view=list (sprints in the viewer's scope) | report&sprintId= | trend.
 * Authorization is the shared performance gate, then the viewer's visibility scope applied INSIDE the queries (see load.ts): a restricted
 * viewer's response is computed only from their own people's issues. Filters (project, board, squad) can only narrow that scope.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const q = req.nextUrl.searchParams;
  const rawProject = q.get("project");
  const project = rawProject ? cleanProject(rawProject) : null;
  if (rawProject && !project) return NextResponse.json({ success: false, message: "Invalid project." }, { status: 422 });
  const rawBoard = q.get("board");
  if (rawBoard && !INT.test(rawBoard)) return NextResponse.json({ success: false, message: "Invalid board." }, { status: 422 });
  const squad = (q.get("squad") ?? "").trim().slice(0, 100) || null;
  const filters: Filters = { project, board: rawBoard ? Number(rawBoard) : null, squad };

  const view = q.get("view") ?? "list";
  try {
    const scope = await scopeFor(user, filters);
    if (view === "list") return NextResponse.json({ success: true, restricted: scope.allowed !== null, sprints: await loadSprintList(scope, filters), options: await loadFilterOptions(scope) }, { headers: NO_STORE });
    if (view === "trend") return NextResponse.json({ success: true, restricted: scope.allowed !== null, ...(await loadSprintTrend(scope, filters)) }, { headers: NO_STORE });
    if (view === "report") {
      const raw = q.get("sprintId") ?? "";
      if (!INT.test(raw)) return NextResponse.json({ success: false, message: "sprintId is required." }, { status: 422 });
      const report = await loadSprintReport(scope, filters, Number(raw));
      // A sprint the viewer has no visible issue in is indistinguishable from one that does not exist.
      if (!report || report.issues.length === 0) return NextResponse.json({ success: false, message: "Sprint not found." }, { status: 404 });
      return NextResponse.json({ success: true, restricted: scope.allowed !== null, report }, { headers: NO_STORE });
    }
    return NextResponse.json({ success: false, message: "Unknown view." }, { status: 422 });
  } catch (error) {
    console.error("Sprint analytics failed:", error);
    return NextResponse.json({ success: false, message: "Could not load sprint analytics." }, { status: 500 });
  }
}
