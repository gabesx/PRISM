import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { runScheduledSyncIfDue } from "@/lib/performance/scheduler";
import { CRON_BACKFILL_BUDGET_MS, runDescriptionBackfillTick } from "@/lib/performance/descriptionBackfill";
import { RECONCILE_BUDGET_MS, runDeletionReconcileTick } from "@/lib/performance/deletionReconcile";
import { runStatusHistoryCatchupTick } from "@/lib/performance/statusHistoryCapture";
import { runScheduledScmSyncIfDue } from "@/lib/scm/scheduler";
import { runScheduledConfluenceSyncIfDue } from "@/lib/performance/confluenceScheduler";
import { runScheduledDigestIfDue } from "@/lib/performance/digest";
import { runScheduledProjectDigestIfDue } from "@/lib/performance/projectDigest";
import { pruneUserActivity } from "@/lib/activity/store";
import { purgeSessions } from "@/lib/sessions";
import { purgeThrottle } from "@/lib/authThrottle";
import { purgeOidcFlows } from "@/lib/oidc/flows";
import { purgeLinkChallenges } from "@/lib/linkChallenges";
import { prismTick } from "@/lib/prism/process";

// Cron target: the `cron` container (docker/docker-compose.yml) calls this hourly with
// `Authorization: Bearer $CRON_SECRET`.
// The frequency gate lives in settings (performance.auto_sync_enabled/
// frequency/weekdays/custom_days/hour, read by jiraSyncDue() in
// syncSchedule.ts), so the cron schedule only needs to fire at least as often
// as the finest schedule an admin can configure.
export const maxDuration = 300; // incremental syncs are seconds; first-ever run is a full pull

// Hash both sides so the comparison is constant-time and length-independent.
function bearerMatches(header: string | null, secret: string): boolean {
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`));
}

export async function GET(req: NextRequest) {
  const startedAt = Date.now();
  const secret = process.env.CRON_SECRET;
  if (!secret || !bearerMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
  }

  // Run both schedulers independently so one failing doesn't skip the other.
  // Each is throttled by its own settings gate, so most fires are no-ops.
  const jira = await runScheduledSyncIfDue().catch((error) => {
    console.error("[cron] Jira scheduled sync failed:", error);
    return { ran: false, reason: "error" as const };
  });
  // Fill Jira descriptions that the incremental sync never revisits (issues unchanged since the column was added). Bounded by a time
  // budget so it cannot push this request past its deadline; a no-op once every description is filled (and for 24 h after).
  const elapsed = Date.now() - startedAt;
  const descriptionBackfill =
    elapsed > 150_000
      ? { ran: false, reason: "skipped: the sync used the request time" }
      : await runDescriptionBackfillTick({ maxMs: Math.min(CRON_BACKFILL_BUDGET_MS, 240_000 - elapsed) }).catch((error) => {
          console.error("[cron] Description backfill failed:", error);
          return { ran: false, reason: "error" };
        });
  // Old issues with no stored status history. OFF unless performance.status_history_catchup is true. Time-boxed like the others.
  const catchupElapsed = Date.now() - startedAt;
  const statusHistoryCatchup =
    catchupElapsed > 180_000
      ? { ran: false, reason: "skipped: the sync used the request time" }
      : await runStatusHistoryCatchupTick({ maxMs: Math.min(60_000, 250_000 - catchupElapsed) }).then(
          (r) => ({ ran: r.ran, reason: r.reason, ...(r.result ? { read: r.result.read, complete: r.result.complete, deferred: r.result.deferred, notFound: r.result.notFoundKeys.length } : {}) }),
          (error) => {
            console.error("[cron] Status history catch-up failed:", error);
            return { ran: false, reason: "error" };
          }
        );
  // Deleted-issue reconciliation asks Jira whether issues still exist. OFF unless performance.deleted_issue_reconcile is "dry_run" or "on".
  const reconcileElapsed = Date.now() - startedAt;
  const deletionReconcile =
    reconcileElapsed > 200_000
      ? { ran: false, reason: "skipped: the sync used the request time" }
      : await runDeletionReconcileTick({ maxMs: Math.min(RECONCILE_BUDGET_MS, 270_000 - reconcileElapsed) }).then(
          (r) => ({ ran: r.ran, reason: r.reason, ...(r.summary ? { checked: r.summary.checked, newMissing: r.summary.newMissing, pendingReview: r.summary.pendingReview, confirmedDeleted: r.summary.confirmedDeleted.length, moved: r.summary.moved.length, restored: r.summary.restored.length, unverifiable: r.summary.unverifiable, anomaly: r.summary.anomaly } : {}) }),
          (error) => {
            console.error("[cron] Deleted-issue reconcile failed:", error);
            return { ran: false, reason: "error" };
          }
        );
  const scm = await runScheduledScmSyncIfDue().catch((error) => {
    console.error("[cron] SCM scheduled sync failed:", error);
    return { ran: false, reason: "error" as const };
  });
  const confluence = await runScheduledConfluenceSyncIfDue().catch((error) => {
    console.error("[cron] Confluence scheduled sync failed:", error);
    return { ran: false, reason: "error" as const };
  });
  const digest = await runScheduledDigestIfDue().catch((error) => {
    console.error("[cron] Weekly digest failed:", error);
    return { ran: false, reason: "error" as const };
  });
  const projectDigest = await runScheduledProjectDigestIfDue().catch((error) => {
    console.error("[cron] Project status digest failed:", error);
    return { ran: false, reason: "error" as const };
  });
  const activityPruned = await pruneUserActivity().catch((error) => {
    console.error("[cron] Activity log prune failed:", error);
    return 0;
  });
  // PRISM (GitHub integration): drain the webhook inbox, reconcile installations and repositories with GitHub (read-only), prune old deliveries.
  // A no-op while PRISM is switched off.
  const prism = await prismTick().catch((error) => {
    console.error("[cron] PRISM tick failed:", error);
    return null;
  });
  // Sessions and sign-in counters that can never matter again: bounded storage for both.
  const authPurged = await Promise.all([purgeSessions(), purgeThrottle(), purgeOidcFlows(), purgeLinkChallenges()])
    .then(([sessions, throttle, oidcFlows, linkChallenges]) => ({ sessions, throttle, oidcFlows, linkChallenges }))
    .catch((error) => {
      console.error("[cron] Auth state purge failed:", error);
      return { sessions: 0, throttle: 0, oidcFlows: 0, linkChallenges: 0 };
    });
  // Key order matters: the cron container logs only the first 400 characters of this body, so the compact results come first and the
  // large Jira sync result after them.
  return NextResponse.json({ success: true, deletionReconcile, descriptionBackfill, statusHistoryCatchup, jira, scm, confluence, digest, projectDigest, activityPruned, authPurged, prism: prism ? { sweep: prism.sweep, reconcile: prism.reconcile, pruned: prism.pruned, sync: prism.sync, housekeeping: prism.housekeeping } : null });
}
