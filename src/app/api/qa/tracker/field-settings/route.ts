import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { setSetting } from "@/lib/settings";
import {
  parseExcludedFields,
  TRACKER_EXCLUDED_FIELDS_SETTING_KEY,
} from "@/lib/performance/qaTracker";

/** Incomplete Field Settings — which fields count as "missing". Shared by everyone. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  // Changes what every viewer sees, so it follows General settings access.
  if (user.role !== "admin" && user.role !== "manager") {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { excluded_fields?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid JSON body." }, { status: 400 });
  }
  if (!Array.isArray(body.excluded_fields)) {
    return NextResponse.json({ success: false, message: "excluded_fields must be an array." }, { status: 422 });
  }

  const excluded = parseExcludedFields(body.excluded_fields);
  await setSetting(TRACKER_EXCLUDED_FIELDS_SETTING_KEY, excluded);
  return NextResponse.json({ success: true, excluded_fields: excluded });
}
