import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { BackfillAlreadyRunningError, BackfillBatchError, runBackfillFromHistory } from "@/lib/backfill";

// Rebuilding ~10k issues takes a while — long function budget.
export const maxDuration = 300;
// The run stops starting new batches after this long and returns a cursor, so a slow database ends in a clean "continue" instead of a killed request.
const RUN_BUDGET_MS = 240_000;

// PRD §3.7 — guards in order: permission gate → admin role → ALLOW_WEB_MIGRATE flag.
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (user.role !== "admin") {
    return NextResponse.json(
      { success: false, message: "Admin access is required to run performance backfill." },
      { status: 403 }
    );
  }
  if (process.env.ALLOW_WEB_MIGRATE !== "true") {
    return NextResponse.json(
      { success: false, message: "Web-triggered backfill is disabled (ALLOW_WEB_MIGRATE)." },
      { status: 403 }
    );
  }

  // `--reset` (PRD §10.2): also purge orphaned rows. Body is optional.
  // `resume_after`: the `next_cursor` of an earlier, unfinished call — the run continues after that issue key.
  let reset = false;
  let resumeAfter: string | null = null;
  try {
    const body = await req.json();
    reset = Boolean(body?.reset);
    if (typeof body?.resume_after === "string" && body.resume_after.length > 0 && body.resume_after.length <= 200) resumeAfter = body.resume_after;
  } catch {
    // no/invalid body → plain backfill
  }

  try {
    const result = await runBackfillFromHistory(user.id, { reset, resumeAfter, deadlineAt: Date.now() + RUN_BUDGET_MS });
    const skipped = result.issuesOversized
      ? ` ${result.issuesOversized} issue(s) were skipped because their history is too large to load safely; their existing rows are unchanged (see the audit log).`
      : "";
    if (result.completed === false) {
      return NextResponse.json({
        success: true,
        message: `Performance backfill paused after ${result.issuesProcessed} issues; send it again to continue.${skipped}`,
        performance_backfill: result,
        next_cursor: result.nextCursor ?? null,
      });
    }
    const resetNote = reset
      ? `, purged ${result.issuesArchived ?? 0} orphaned issue(s) + ${result.dimensionsArchived ?? 0} dimension(s)`
      : "";
    return NextResponse.json({
      success: true,
      message: `Performance backfill completed (${result.issuesProcessed} issues${resetNote}).${skipped}`,
      performance_backfill: result,
    });
  } catch (error) {
    if (error instanceof BackfillAlreadyRunningError) {
      return NextResponse.json({ success: false, message: "A performance backfill is already running. Try again when it finishes." }, { status: 409 });
    }
    if (error instanceof BackfillBatchError) {
      console.error(`Performance backfill failed (user ${user.id}, run ${error.runId}, batch ${error.batch}):`, error);
      // Everything before the failed batch is committed; the cursor lets the next call continue from there.
      return NextResponse.json(
        { success: false, message: "Performance backfill failed. Please check server logs.", next_cursor: error.lastCursor },
        { status: 500 }
      );
    }
    console.error(`Performance backfill failed (user ${user.id}):`, error);
    return NextResponse.json(
      { success: false, message: "Performance backfill failed. Please check server logs." },
      { status: 500 }
    );
  }
}
