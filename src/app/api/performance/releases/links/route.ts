import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { LinkError, listLinkables, setVersionReportLink } from "@/lib/performance/releaseAnalytics/load";

export const dynamic = "force-dynamic";

// Admin only (manage_settings). The mapping from a Jira version to a Test Completion Report is explicit: nothing infers it from names or
// dates. Every change is written to the audit log.
export async function GET() {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  return NextResponse.json({ success: true, ...(await listLinkables()) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ success: false, message: "Send a JSON body." }, { status: 400 });
  }
  const versionId = body.versionId;
  const reportId = body.reportId === null ? null : body.reportId;
  if (typeof versionId !== "number" || !Number.isInteger(versionId) || versionId <= 0) return NextResponse.json({ success: false, message: "versionId is required." }, { status: 422 });
  if (reportId !== null && (typeof reportId !== "number" || !Number.isInteger(reportId) || reportId <= 0)) return NextResponse.json({ success: false, message: "reportId must be a report id or null." }, { status: 422 });
  try {
    await setVersionReportLink(user.id, versionId, reportId as number | null);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof LinkError) return NextResponse.json({ success: false, message: error.message }, { status: 422 });
    console.error("Release link update failed:", error);
    return NextResponse.json({ success: false, message: "Could not update the link." }, { status: 500 });
  }
}
