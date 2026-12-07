import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewDataHealth } from "@/lib/nav";
import { loadDataHealth } from "@/lib/performance/dataHealthLoad";
import { qualityScopeFor } from "@/lib/performance/dataHealthAccess";

export const dynamic = "force-dynamic";

/** The Data Health report. Read-only, from records already in the database; admin and manager only. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewDataHealth(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  try {
    return NextResponse.json({ success: true, report: await loadDataHealth(new Date(), await qualityScopeFor(user)) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Data Health report failed:", error);
    return NextResponse.json({ success: false, message: "Could not load the Data Health report." }, { status: 500 });
  }
}
