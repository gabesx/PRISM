import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { parseReport } from "@/lib/performance/testReportSections";

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { id?: unknown; report?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // validation below rejects the empty body
  }
  const id = typeof body.id === "number" && Number.isSafeInteger(body.id) ? body.id : 0;
  if (!id) {
    return NextResponse.json({ success: false, message: "Save Scope first." }, { status: 422 });
  }
  const report = parseReport(body.report);
  if (!report) {
    return NextResponse.json(
      {
        success: false,
        message:
          "Check the report: dates must be real dates, counts whole numbers from 0, every sign-off needs a name, and text and lists have length limits.",
      },
      { status: 422 }
    );
  }

  const { count } = await prisma.testReport.updateMany({ where: { id }, data: { report } });
  if (count === 0) {
    return NextResponse.json({ success: false, message: "Document not found. Save Scope first." }, { status: 422 });
  }
  return NextResponse.json({ success: true, report });
}
