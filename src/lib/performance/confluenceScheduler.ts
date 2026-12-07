import { getSetting } from "@/lib/settings";
import { getAtlassianSiteCreds, isConfluenceEnabled, syncConfluenceActivity, type ConfluenceSyncResult } from "./confluence";

// Confluence auto-sync — same "is it due?" shape as the Jira/SCM schedulers
// (scheduler.ts / scm/scheduler.ts), but a fixed daily cadence rather than a
// configurable frequency: Confluence activity changes slowly, and a
// separate setting would just be unused complexity.
export const CONFLUENCE_SYNC_MIN_INTERVAL_MS = 20 * 60 * 60_000; // ~20h, with slack for cron jitter/retries

export type ConfluenceScheduledOutcome = {
  ran: boolean;
  reason: string;
  result?: ConfluenceSyncResult;
};

export async function runScheduledConfluenceSyncIfDue(): Promise<ConfluenceScheduledOutcome> {
  if (!(await isConfluenceEnabled())) return { ran: false, reason: "Confluence disabled" };

  const creds = await getAtlassianSiteCreds();
  if (!creds) return { ran: false, reason: "Atlassian credentials incomplete" };

  const lastSyncAt = await getSetting<string>("confluence.last_sync_at");
  const lastMs = lastSyncAt ? new Date(lastSyncAt).getTime() : 0;
  if (Date.now() - lastMs < CONFLUENCE_SYNC_MIN_INTERVAL_MS) {
    return { ran: false, reason: `not due yet (last sync ${lastSyncAt})` };
  }

  const result = await syncConfluenceActivity(creds, lastSyncAt ?? null);
  return { ran: true, reason: "synced", result };
}
