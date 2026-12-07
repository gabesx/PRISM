import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { previewPolicy } from "@/lib/classification/overview";

export const dynamic = "force-dynamic";

// Read-only preview of a prospective project policy. Administrators only. Applies nothing and writes nothing.
const list = (v: string | null) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20);

export async function GET(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  const q = req.nextUrl.searchParams;
  const projectKey = (q.get("project") ?? "").trim();
  if (!projectKey || projectKey.length > 120) return NextResponse.json({ success: false, message: "project is required." }, { status: 422 });
  try {
    const preview = await previewPolicy({ projectKey, include: list(q.get("include")), exclude: list(q.get("exclude")) });
    if (!preview) return NextResponse.json({ success: false, message: "Unknown project." }, { status: 404 });
    return NextResponse.json({ success: true, preview }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Classification preview failed:", error);
    return NextResponse.json({ success: false, message: "Could not compute the preview." }, { status: 500 });
  }
}
