import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewAlerts } from "@/lib/nav";
import { evaluateAlertsShared } from "@/lib/performance/alerts/evaluate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The alert evaluation, for the Alert Center. Read-only, from records the app already holds, and limited to the people the caller may
 * see. Administrators and managers only: it is not opened to supervisors or plain users, who have no organisation-wide view.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewAlerts(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  try {
    const result = await evaluateAlertsShared(user);
    return NextResponse.json({ success: true, ...result, can_configure: user.role === "admin" }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Alert evaluation failed:", error);
    // A failed evaluation is reported as a failure, never as "no alerts".
    return NextResponse.json({ success: false, message: "The alerts could not be evaluated." }, { status: 500 });
  }
}
