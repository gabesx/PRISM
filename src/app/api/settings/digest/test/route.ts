import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { sendDigestNow } from "@/lib/performance/digest";
import { prisma } from "@/lib/db";

// Two unrestricted buildTeamRows windows on a cache miss — same cost as
// loading Team Performance twice.
export const maxDuration = 120;

/**
 * Send the weekly digest immediately, ignoring the weekday/hour/once-a-week
 * gates. This is the Settings test button: it posts a real message into the
 * configured Chat space, so it is manage_settings-only and audited.
 */
export async function POST() {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const log = await sendDigestNow("manual");
  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: "settings.digest.test_send",
      details: JSON.stringify({ ok: log.ok, status: log.status ?? null, week: log.week }),
    },
  });

  // The attempt itself succeeded even when Chat rejected it — the log carries
  // the outcome, so the form can render a red line instead of a network error.
  return NextResponse.json({ success: log.ok, message: log.message, last_send: log });
}
