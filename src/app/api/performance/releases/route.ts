import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { cleanProject, scopeFor } from "@/lib/performance/sprintAnalytics/load";
import { loadReleaseComparison, loadReleaseDetail, loadVersionList } from "@/lib/performance/releaseAnalytics/load";

export const dynamic = "force-dynamic";

const INT = /^\d{1,9}$/;
const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Release analytics (Jira versions). view=list | detail&versionId= | compare.
 * Fail closed: Jira issue data is limited to the viewer's visibility inside the queries; Test Completion Report data is read only for
 * unrestricted viewers; a release only partly visible to the viewer is reported as Unknown. The response is never cached.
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
  const view = q.get("view") ?? "list";
  if (!["list", "detail", "compare"].includes(view)) return NextResponse.json({ success: false, message: "Unknown view." }, { status: 422 });
  let versionId = 0;
  if (view === "detail") {
    const raw = q.get("versionId") ?? "";
    if (!INT.test(raw)) return NextResponse.json({ success: false, message: "versionId is required." }, { status: 422 });
    versionId = Number(raw);
  }
  try {
    // If the viewer's scope cannot be resolved this throws and the request fails; it never falls back to "everyone".
    const scope = await scopeFor(user, { project });
    const restricted = scope.allowed !== null;
    if (view === "list") return NextResponse.json({ success: true, restricted, versions: await loadVersionList(scope, project) }, { headers: NO_STORE });
    if (view === "compare") return NextResponse.json({ success: true, restricted, releases: await loadReleaseComparison(scope, project) }, { headers: NO_STORE });
    const detail = await loadReleaseDetail(scope, versionId);
    // A version the viewer has no visible issue in is indistinguishable from one that does not exist.
    if (!detail || (restricted && detail.issues.length === 0)) return NextResponse.json({ success: false, message: "Release not found." }, { status: 404 });
    return NextResponse.json({ success: true, restricted, release: detail }, { headers: NO_STORE });
  } catch (error) {
    console.error("Release analytics failed:", error);
    return NextResponse.json({ success: false, message: "Could not load release analytics." }, { status: 500 });
  }
}
