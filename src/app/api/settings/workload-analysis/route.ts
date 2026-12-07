import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { defaultTemplate, sanitizeTemplate } from "@/lib/performance/workloadAnalysis";
import { loadTemplate, saveTemplate } from "@/lib/performance/workloadAnalysisStore";

/** Admin-only: the Workload Analysis template (sections, rows, frequencies, work hours). */
export async function GET() {
  if (!(await requirePermission("manage_settings"))) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  return NextResponse.json({ success: true, template: await loadTemplate(), defaults: defaultTemplate() });
}

export async function PUT(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  let body: { template?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const template = sanitizeTemplate(body.template);
  await saveTemplate(template);
  await prisma.auditLog.create({
    data: { userId: user.id, action: "settings.workload_analysis_template_updated", details: JSON.stringify({}) },
  });
  return NextResponse.json({ success: true, template });
}
