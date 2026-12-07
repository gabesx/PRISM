import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { parseChecklist, parseReleasedOn } from "@/lib/performance/testReportRelease";

/**
 * Saves a report's release tracking: the date it went or goes live, and its checklist. Only these two columns are written, so
 * the report text saved from the editor is never touched, and the editor cannot overwrite a tick made here.
 */
export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { id?: unknown; releasedOn?: unknown; checklist?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // validation below rejects the empty body
  }
  const id = typeof body.id === "number" && Number.isSafeInteger(body.id) && body.id > 0 ? body.id : 0;
  if (!id) return NextResponse.json({ success: false, message: "Report not found." }, { status: 422 });
  const releasedOn = parseReleasedOn(body.releasedOn);
  if (releasedOn === undefined) {
    return NextResponse.json({ success: false, message: "The release date must be a real date." }, { status: 422 });
  }
  const checklist = parseChecklist(body.checklist);
  if (!checklist) {
    return NextResponse.json({ success: false, message: "The checklist takes up to 12 items, each with a label of up to 120 characters." }, { status: 422 });
  }

  const { count } = await prisma.testReport.updateMany({
    where: { id },
    data: { releasedOn: releasedOn ? new Date(`${releasedOn}T00:00:00Z`) : null, releaseChecklist: checklist },
  });
  if (count === 0) return NextResponse.json({ success: false, message: "Report not found." }, { status: 404 });
  return NextResponse.json({ success: true, releasedOn, checklist });
}
