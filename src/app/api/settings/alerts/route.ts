import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { canViewAlerts } from "@/lib/nav";
import { ALERTS_SETTING_KEY, resetAlertsCache } from "@/lib/performance/alerts/evaluate";
import { LIMITS, RULES, RULE_IDS, UNSUPPORTED_RULES, parseConfig, readConfig } from "@/lib/performance/alerts/engine";

export const dynamic = "force-dynamic";

const catalog = (isAdmin: boolean) =>
  RULE_IDS.filter((id) => isAdmin || !RULES[id].adminOnly).map((id) => {
    const { defaults, ...rest } = RULES[id];
    return { ...rest, defaults };
  });

/** The configuration and the rule catalogue. Administrators and managers read it; only an administrator changes it. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewAlerts(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const isAdmin = user.role === "admin";
  const config = readConfig(await getSetting(ALERTS_SETTING_KEY));
  const visible = Object.fromEntries(Object.entries(config.rules).filter(([id]) => isAdmin || !RULES[id as keyof typeof RULES].adminOnly));
  return NextResponse.json(
    { success: true, config: { ...config, rules: visible }, rules: catalog(isAdmin), unsupported: UNSUPPORTED_RULES, limits: LIMITS, can_edit: isAdmin },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !hasPermission(user, "manage_settings")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const parsed = parseConfig(body);
  if (!parsed.ok) return NextResponse.json({ success: false, message: parsed.message }, { status: 422 });

  const before = readConfig(await getSetting(ALERTS_SETTING_KEY));
  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: "alerts.config_changed",
      resourceType: "setting",
      resourceId: ALERTS_SETTING_KEY,
      details: JSON.stringify({ enabled: parsed.config.enabled }),
      beforeState: JSON.stringify(before),
      afterState: JSON.stringify(parsed.config),
    },
  });
  await setSetting(ALERTS_SETTING_KEY, parsed.config);
  resetAlertsCache();
  return NextResponse.json({ success: true, config: parsed.config });
}
