import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { sendProjectStatusNow } from "@/lib/performance/projectDigest";
import { prisma } from "@/lib/db";

// Scans every issue touched in the lookback window plus their history.
export const maxDuration = 120;

/** Send the project-status digest immediately — the Settings test button. */
export async function POST() {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const log = await sendProjectStatusNow("manual");
  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: "settings.digest.project_status.test_send",
      details: JSON.stringify({ ok: log.ok, status: log.status ?? null }),
    },
  });

  return NextResponse.json({ success: log.ok, message: log.message, last_send: log });
}
