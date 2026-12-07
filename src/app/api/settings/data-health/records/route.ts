import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewDataHealth } from "@/lib/nav";
import { isQualityCheckId } from "@/lib/performance/dataHealth";
import { loadQualityDrilldown } from "@/lib/performance/dataHealthLoad";
import { RECORDS_SCOPE_MESSAGE, canListRecords, qualityScopeFor } from "@/lib/performance/dataHealthAccess";

export const dynamic = "force-dynamic";

/** The records behind one data-quality count (the first 50). Read-only; admin and manager only. */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewDataHealth(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (!(await canListRecords(user))) return NextResponse.json({ success: false, message: RECORDS_SCOPE_MESSAGE }, { status: 403 });
  const check = req.nextUrl.searchParams.get("check") ?? "";
  if (!isQualityCheckId(check)) return NextResponse.json({ success: false, message: "Unknown check." }, { status: 422 });
  try {
    const result = await loadQualityDrilldown(check, await qualityScopeFor(user));
    return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Data Health drill-down failed:", error);
    return NextResponse.json({ success: false, message: "Could not load these records." }, { status: 500 });
  }
}
