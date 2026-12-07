import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewDataHealth } from "@/lib/nav";
import { loadOverallFreshness } from "@/lib/performance/dataHealthLoad";

export const dynamic = "force-dynamic";

/**
 * One word for the dashboard's freshness indicator. Anyone who can open the dashboard gets the overall state; only admins
 * and managers are told they may open Data Health. Nothing about individual sources, errors or counts leaves here.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  try {
    const { overall } = await loadOverallFreshness();
    return NextResponse.json(
      { success: true, state: overall, can_open: canViewDataHealth(user.role) },
      { headers: { "Cache-Control": "private, max-age=60" } }
    );
  } catch (error) {
    console.error("Data freshness failed:", error);
    // An unreadable status is "unknown", never "healthy".
    return NextResponse.json({ success: true, state: "unknown", can_open: canViewDataHealth(user.role) });
  }
}
