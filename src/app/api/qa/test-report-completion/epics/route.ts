import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";

const MIN_QUERY = 2;
const MAX_QUERY = 80;
const RESULT_CAP = 20;
const REQUESTS_PER_MINUTE = 60;

type Row = { key: string; summary: string | null; children: number };

/** `%`, `_` and the escape character mean themselves in a search, not "anything". */
const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Epics to pick as a report's scope, found by key or title. They come from the parent link on synced issues, so every
 * epic that has work under it is found, even one whose own issue was never synced.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length < MIN_QUERY || q.length > MAX_QUERY) {
    return NextResponse.json({ success: false, message: `Type ${MIN_QUERY} to ${MAX_QUERY} characters to search.` }, { status: 422 });
  }
  const budget = await hitRateLimit(`trc-epics:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const pattern = `%${likeEscape(q)}%`;
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT parent_key AS key, MAX(parent_summary) AS summary, COUNT(*)::int AS children
    FROM jira_issues
    WHERE deleted_at IS NULL AND parent_type = 'Epic' AND parent_key IS NOT NULL
      AND (parent_key ILIKE ${pattern} OR parent_summary ILIKE ${pattern})
    GROUP BY parent_key
    ORDER BY (UPPER(parent_key) = UPPER(${q})) DESC, COUNT(*) DESC, parent_key
    LIMIT ${RESULT_CAP}
  `;
  return NextResponse.json({
    success: true,
    epics: rows.map((r) => ({ key: r.key, summary: r.summary ?? "", children: r.children })),
  });
}
