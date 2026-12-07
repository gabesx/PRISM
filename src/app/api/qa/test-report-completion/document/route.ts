import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";

const REQUESTS_PER_MINUTE = 10;

/**
 * Permanently deletes one report. The caller must send the report's release name exactly as stored (the "type the name to confirm"
 * step), so a stray request cannot delete anything. The deletion and an audit entry holding a full snapshot of the report are one
 * transaction: either both happen or neither does, and the snapshot lets an administrator restore the report by hand.
 */
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { id?: unknown; confirm?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // validation below rejects the empty body
  }
  const id = typeof body.id === "number" && Number.isSafeInteger(body.id) && body.id > 0 ? body.id : 0;
  const confirm = typeof body.confirm === "string" ? body.confirm.trim() : "";
  if (!id) return NextResponse.json({ success: false, message: "Report not found." }, { status: 422 });

  const budget = await hitRateLimit(`trc-delete:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    const row = await tx.testReport.findUnique({ where: { id } });
    if (!row) return { kind: "missing" as const };
    if (confirm !== row.release.trim()) return { kind: "mismatch" as const };
    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "test_report.deleted",
        resourceType: "test_report",
        resourceId: String(row.id),
        details: JSON.stringify({ id: row.id, projectKey: row.projectKey, release: row.release, year: row.year, squad: row.squad }),
        beforeState: JSON.stringify(row),
      },
    });
    await tx.testReport.delete({ where: { id } });
    return { kind: "deleted" as const, release: row.release };
  });

  if (result.kind === "missing") return NextResponse.json({ success: false, message: "Report not found. It may already have been deleted." }, { status: 404 });
  if (result.kind === "mismatch") {
    return NextResponse.json({ success: false, message: "The name does not match. Type the report's release name exactly to confirm." }, { status: 422 });
  }
  return NextResponse.json({ success: true, release: result.release });
}
