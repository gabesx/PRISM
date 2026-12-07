import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { fetchJqlApproximateCount, getJiraCreds } from "@/lib/performance/jira";
import {
  JiraSyncAlreadyRunningError,
  finishCustomJqlSyncRun,
  runCustomJqlSyncBatch,
  startCustomJqlSyncRun,
} from "@/lib/performance/sync";
import { setSetting } from "@/lib/settings";

// Each call does at most one Jira results page — short by design, unlike the
// 300s full-sync route (which loops to exhaustion in one invocation).
export const maxDuration = 60;

const MIN_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 2000;
const MIN_MAX_ISSUES = 1;
const MAX_MAX_ISSUES = 100_000;
const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_MAX_ISSUES = 10_000;

const CUSTOM_JQL_CONFIG_KEY = "performance.jira.custom_jql_config";

type CustomJqlConfig = { jql: string; batchSize: number; maxIssues: number };

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

// Same guard chain as /api/performance/sync (PRD §3.7): permission gate →
// admin role → ALLOW_WEB_MIGRATE flag.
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
  const action = typeof body.action === "string" ? body.action : "run";

  if (action === "save_config") {
    const jql = typeof body.jql === "string" ? body.jql : "";
    const batchSize = clamp(Number(body.batch_size) || DEFAULT_BATCH_SIZE, MIN_BATCH_SIZE, MAX_BATCH_SIZE);
    const maxIssues = clamp(Number(body.max_issues) || DEFAULT_MAX_ISSUES, MIN_MAX_ISSUES, MAX_MAX_ISSUES);
    const config: CustomJqlConfig = { jql, batchSize, maxIssues };
    await setSetting(CUSTOM_JQL_CONFIG_KEY, config);
    return NextResponse.json({ success: true, message: "Configuration saved." });
  }

  const jql = typeof body.jql === "string" ? body.jql.trim() : "";
  if (!jql) {
    return NextResponse.json({ success: false, message: "A JQL query is required." }, { status: 422 });
  }

  if (action === "preview") {
    const creds = await getJiraCreds();
    if (!creds) {
      return NextResponse.json(
        { success: false, message: "Jira is not configured — set the site URL, account email, and API token in Settings and enable the integration." },
        { status: 422 }
      );
    }
    const expectedTotal = await fetchJqlApproximateCount(creds, jql);
    return NextResponse.json({ success: true, jql_used: jql, expected_total: expectedTotal });
  }

  // action === "run" — process exactly one batch (Jira results page).
  const batchSize = clamp(Number(body.batch_size) || DEFAULT_BATCH_SIZE, MIN_BATCH_SIZE, MAX_BATCH_SIZE);
  const maxIssues = clamp(Number(body.max_issues) || DEFAULT_MAX_ISSUES, MIN_MAX_ISSUES, MAX_MAX_ISSUES);
  const cursor = typeof body.cursor === "string" ? body.cursor : null;
  const expectedTotal = typeof body.expected_total === "number" ? body.expected_total : null;
  let runId = typeof body.run_id === "number" ? body.run_id : null;

  try {
    if (runId == null) {
      const started = await startCustomJqlSyncRun(jql, expectedTotal);
      runId = started.runId;
    }

    const batch = await runCustomJqlSyncBatch({
      runId,
      jql,
      batchSize,
      maxIssues,
      cursor,
      actorUserId: user.id,
    });

    const success = batch.errors.length === 0;
    if (batch.done) {
      await finishCustomJqlSyncRun(runId, success);
    }

    return NextResponse.json({
      success,
      run_id: runId,
      jql_used: jql,
      batch_index: batch.batchIndex,
      batch_processed: batch.batchProcessed,
      batch_new: batch.batchNew,
      batch_updated: batch.batchUpdated,
      total_processed: batch.totalProcessed,
      new_issues: batch.newIssues,
      updated_issues: batch.updatedIssues,
      deleted_issues: batch.deletedIssues,
      expected_total: batch.expectedTotal,
      next_cursor: batch.nextCursor,
      done: batch.done,
      errors: batch.errors,
    });
  } catch (error) {
    if (error instanceof JiraSyncAlreadyRunningError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 409 });
    }
    console.error(`Custom JQL sync failed (user ${user.id}):`, error);
    const message =
      error instanceof Error && error.message.startsWith("Jira is not configured")
        ? error.message
        : "Custom JQL sync failed. Please check server logs.";
    return NextResponse.json({ success: false, message, run_id: runId }, { status: 500 });
  }
}
