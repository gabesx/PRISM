import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getPerfConfig } from "@/lib/performance/config";
import { loadTrackerDescription } from "@/lib/performance/qaTrackerData";

/** Full Jira description of one Defect Tracker issue. The list only carries a preview; the table fetches this on expand. */

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const { key } = await params;
  if (!ISSUE_KEY.test(key)) {
    return NextResponse.json({ success: false, message: "Invalid issue key." }, { status: 400 });
  }

  try {
    const cfg = await getPerfConfig();
    const detail = await loadTrackerDescription(key.toUpperCase(), cfg.bugIssueTypeNames, cfg.defectIssueTypeNames);
    if (!detail) return NextResponse.json({ success: false, message: "Issue not found." }, { status: 404 });
    return NextResponse.json(
      { success: true, key: key.toUpperCase(), state: detail.state, description: detail.description },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("QA tracker description failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load description." }, { status: 500 });
  }
}
