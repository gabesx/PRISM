import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { JiraSyncAlreadyRunningError, runJiraSync } from "@/lib/performance/sync";
import { defaultJiraSyncStartDate, isValidDateStr } from "@/lib/performance/dates";

// Full syncs pull the whole period from Jira (~1–2 min) — needs a long
// function budget.
export const maxDuration = 300;

// Same guard chain as the backfill endpoint (PRD §3.7):
// permission gate → admin role → ALLOW_WEB_MIGRATE flag.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (user.role !== "admin") {
    return NextResponse.json(
      { success: false, message: "Admin access is required to run a Jira sync." },
      { status: 403 }
    );
  }
  if (process.env.ALLOW_WEB_MIGRATE !== "true") {
    return NextResponse.json(
      { success: false, message: "Web-triggered sync is disabled (ALLOW_WEB_MIGRATE)." },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => ({}) as Record<string, unknown>);
  const rawStart = typeof body?.start_date === "string" ? body.start_date : "";
  if (rawStart && !isValidDateStr(rawStart)) {
    return NextResponse.json(
      { success: false, message: "`start_date` must be Y-m-d." },
      { status: 422 }
    );
  }
  const startDate = rawStart || defaultJiraSyncStartDate();

  try {
    const result = await runJiraSync(user.id, startDate);
    const warning = result.truncated
      ? " WARNING: the search hit the safety cap — results are incomplete, narrow the date range and sync again."
      : "";
    return NextResponse.json({
      success: true,
      message:
        `Jira sync completed — ${result.issuesSynced} issues pulled (created ≥ ${startDate}): ` +
        `${result.rowsAppended} snapshots appended, ${result.rowsSkipped} unchanged, ` +
        `${result.rowsPruned} pruned, ${result.usersUpserted} users updated.${warning}`,
      jira_sync: { ...result, start_date: startDate },
    });
  } catch (error) {
    if (error instanceof JiraSyncAlreadyRunningError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 409 });
    }
    console.error(`Jira sync failed (user ${user.id}):`, error);
    const message =
      error instanceof Error && error.message.startsWith("Jira is not configured")
        ? error.message
        : "Jira sync failed. Please check server logs.";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
