import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { NOTE_MAX_LENGTH, normalizeEffort, normalizeTestTypes } from "@/lib/performance/testReportTestingPerformed";

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { id?: unknown; testTypes?: unknown; effort?: unknown; effortNote?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // validation below rejects the empty body
  }
  const id = typeof body.id === "number" && Number.isSafeInteger(body.id) ? body.id : 0;
  const testTypes = normalizeTestTypes(body.testTypes);
  const effort = normalizeEffort(body.effort);
  const effortNote = typeof body.effortNote === "string" ? body.effortNote.trim() : "";
  if (!id) {
    return NextResponse.json({ success: false, message: "Save Scope first." }, { status: 422 });
  }
  if (!testTypes || !effort) {
    return NextResponse.json(
      {
        success: false,
        message:
          "Each table takes up to 20 rows with a name, a valid status, and effort in days (0 or more, one decimal).",
      },
      { status: 422 }
    );
  }
  if (effortNote.length > NOTE_MAX_LENGTH) {
    return NextResponse.json(
      { success: false, message: `The note takes up to ${NOTE_MAX_LENGTH} characters.` },
      { status: 422 }
    );
  }

  const { count } = await prisma.testReport.updateMany({
    where: { id },
    data: { testTypes, effort, effortNote: effortNote || null },
  });
  if (count === 0) {
    return NextResponse.json({ success: false, message: "Document not found. Save Scope first." }, { status: 422 });
  }
  return NextResponse.json({ success: true });
}
