import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getJiraCreds } from "@/lib/performance/jira";
import { captureStatusHistoryForKeys } from "@/lib/performance/statusHistoryCapture";
import { getStatusHistoryCoverage } from "@/lib/performance/statusHistoryCoverage";
import { prisma } from "@/lib/db";
import { ScopeError, listRuns, requestStop, resumeRun, startRun } from "@/lib/performance/historyBackfill";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // capture_keys reads Jira synchronously (bounded below)

const MAX_CAPTURE_KEYS = 200;

// Stage 3B-3: the manual changelog backfill. Guards in the same order as the performance backfill:
// permission gate → admin role → (for anything that writes or calls Jira) the ALLOW_WEB_MIGRATE switch.
// Nothing here runs on deploy, on a schedule or from a sync.
async function adminOnly() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) return { error: NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 }) };
  if (user.role !== "admin") return { error: NextResponse.json({ success: false, message: "Admin access is required." }, { status: 403 }) };
  return { user };
}

export async function GET(req: Request) {
  const g = await adminOnly();
  if (g.error) return g.error;
  // ?coverage=1 adds the read-only status-history coverage report (a scan of the issue set, so it is opt-in: the run list is polled).
  const coverage = new URL(req.url).searchParams.get("coverage") === "1" ? await getStatusHistoryCoverage() : undefined;
  return NextResponse.json({ success: true, runs: await listRuns(20), ...(coverage ? { coverage } : {}) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const g = await adminOnly();
  if (g.error) return g.error;
  if (process.env.ALLOW_WEB_MIGRATE !== "true") {
    return NextResponse.json({ success: false, message: "Web-triggered backfill is disabled (ALLOW_WEB_MIGRATE)." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ success: false, message: "Send a JSON body." }, { status: 400 });
  }
  const action = body.action;
  if (action === "capture_keys") {
    // Targeted recovery: store the status history of specific issues. Same idempotent store as the backfill; issues whose history is
    // already complete and unchanged cost no Jira request. Bounded in requests and time, so a big list is finished by sending the rest again.
    const keys = body.keys;
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_CAPTURE_KEYS || !keys.every((k) => typeof k === "string")) {
      return NextResponse.json({ success: false, message: `keys must be 1 to ${MAX_CAPTURE_KEYS} issue keys.` }, { status: 422 });
    }
    const creds = await getJiraCreds();
    if (!creds) return NextResponse.json({ success: false, message: "Jira is not configured." }, { status: 422 });
    try {
      const result = await captureStatusHistoryForKeys(creds, keys as string[], { requestsLeft: 400, deadlineAt: Date.now() + 90_000 });
      await prisma.auditLog
        .create({ data: { userId: g.user.id, action: "history_backfill.capture_keys", resourceType: "history_backfill", resourceId: "keys", details: JSON.stringify({ requested: keys.length, ...result, incompleteKeys: result.incompleteKeys.slice(0, 20) }) } })
        .catch(() => undefined);
      return NextResponse.json({ success: true, result });
    } catch (error) {
      console.error("History capture by key failed:", error);
      return NextResponse.json({ success: false, message: "Could not complete that request." }, { status: 500 });
    }
  }
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  try {
    if (action === "start" || action === "dry_run") {
      const run = await startRun(g.user.id, { mode: action === "dry_run" ? "dry_run" : "execute", scope: body.scope, requestBudget: num(body.requestBudget), timeBudgetSec: num(body.timeBudgetSec) });
      return NextResponse.json({ success: true, run });
    }
    const id = typeof body.runId === "number" && Number.isInteger(body.runId) ? body.runId : null;
    if (id === null) return NextResponse.json({ success: false, message: "runId is required." }, { status: 400 });
    if (action === "pause" || action === "stop") {
      const ok = await requestStop(g.user.id, id, action);
      return NextResponse.json({ success: ok, message: ok ? `Requested ${action}.` : "That run is not running." }, { status: ok ? 200 : 409 });
    }
    if (action === "resume") {
      const out = await resumeRun(g.user.id, id, { requestBudget: num(body.requestBudget), timeBudgetSec: num(body.timeBudgetSec) });
      return NextResponse.json({ success: out.ok, message: out.message ?? "Resumed." }, { status: out.ok ? 200 : 409 });
    }
    return NextResponse.json({ success: false, message: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof ScopeError) return NextResponse.json({ success: false, message: error.message }, { status: error.message.includes("already running") ? 409 : 422 });
    console.error("History backfill request failed:", error);
    return NextResponse.json({ success: false, message: "Could not complete that request." }, { status: 500 });
  }
}
