import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { auditDataIntegrity } from "@/lib/performance/audit";

// Scans the latest snapshot of every issue — give it room.
export const maxDuration = 120;

// PRD §10.2 companion job `performance:audit-data-integrity`. Read-only report,
// so it stops at the admin-role gate (no ALLOW_WEB_MIGRATE — it mutates nothing).
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (user.role !== "admin") {
    return NextResponse.json(
      { success: false, message: "Admin access is required to run the data-integrity audit." },
      { status: 403 }
    );
  }

  try {
    const report = await auditDataIntegrity();
    return NextResponse.json({ success: true, report });
  } catch (error) {
    console.error(`Data-integrity audit failed (user ${user.id}):`, error);
    return NextResponse.json(
      { success: false, message: "Data-integrity audit failed. Please check server logs." },
      { status: 500 }
    );
  }
}
