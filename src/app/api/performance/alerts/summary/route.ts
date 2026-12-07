import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewAlerts } from "@/lib/nav";
import { evaluateAlertsShared } from "@/lib/performance/alerts/evaluate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One line for the Team Performance banner: how many alerts are active and how severe. Nothing about which squad or source, so
 * the banner cannot carry restricted detail. While alerts are switched off it does no work at all beyond reading one setting.
 * states: off (nothing to show), clear (evaluated, none active), alerts, unknown (nothing could be judged), unavailable (it failed).
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewAlerts(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  try {
    const r = await evaluateAlertsShared(user);
    if (!r.enabled) return NextResponse.json({ success: true, state: "off" }, { headers: { "Cache-Control": "private, no-store" } });
    const judged = r.evaluations.some((e) => e.status !== "insufficient_data");
    const state = r.summary.active > 0 ? "alerts" : judged ? "clear" : "unknown";
    return NextResponse.json(
      { success: true, state, active: r.summary.active, critical: r.summary.critical, warning: r.summary.warning, highest: r.summary.highest },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Alert summary failed:", error);
    return NextResponse.json({ success: true, state: "unavailable" }, { headers: { "Cache-Control": "private, no-store" } });
  }
}
