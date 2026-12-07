import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { hitRateLimit } from "@/lib/rateLimit";
import { fetchScopeDraft } from "@/lib/performance/testReportScope";

const REQUESTS_PER_MINUTE = 10;
const LINK_MAX_LENGTH = 500;

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let url = "";
  try {
    const body = (await req.json()) as { url?: unknown };
    if (typeof body.url === "string") url = body.url.trim();
  } catch {
    // falls through to the 422 below
  }
  if (!url || url.length > LINK_MAX_LENGTH) {
    return NextResponse.json({ success: false, message: "A Jira or Confluence link is required." }, { status: 422 });
  }

  const budget = await hitRateLimit(`test-report-scope-draft:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const result = await fetchScopeDraft(url);
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
  return NextResponse.json({ success: true, ...result.draft, projectKey: result.projectKey });
}
