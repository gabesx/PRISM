import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { setActivityLogEnabled } from "@/lib/activity/store";

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { enabled?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  if (typeof body.enabled !== "boolean") {
    return NextResponse.json({ success: false, message: "`enabled` must be a boolean." }, { status: 422 });
  }

  await setActivityLogEnabled(user, body.enabled);
  return NextResponse.json({ success: true, enabled: body.enabled });
}
