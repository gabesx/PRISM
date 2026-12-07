import { syncDb } from "@/lib/db";
import { runBackfillFromHistory } from "@/lib/backfill";
import { getSetting, setSetting } from "@/lib/settings";
import { jiraSyncWindow } from "./jiraJql";
import {
  fetchJiraStatuses,
  fetchLiveIssues,
  fetchRawJqlPage,
  getJiraCreds,
  testJiraConnection,
  JiraCreds,
  LiveJiraIssue,
} from "./jira";
import { DESCRIPTION_FIELD } from "./adf";
import { writeDescriptions, type DescriptionEntry } from "./descriptionStore";
import { markSeenInJira } from "./deletionStore";
import { SYNC_CAPTURE_MAX_MS, SYNC_CAPTURE_MAX_REQUESTS, captureStatusHistory, emptyCaptureSummary, isStatusHistoryCaptureEnabled, loadPendingQueue, mergeCaptureSummary, nextPendingQueue, savePendingQueue, type CaptureSummary } from "./statusHistoryCapture";
import { EXTRA_FIELDS, createMetadataCapture, isMetadataCaptureEnabled, type MetadataStats } from "./jiraMetadata";

// Jira → jira_table_history sync (the PRD §1 "Jira Cloud ──sync──▶ raw_history"
// arrow). Appends a snapshot per issue only when it differs from the current
// latest one, upserts the jira_users dimension, rebuilds the star schema, and
// prunes superseded snapshots past the retention window.

const HISTORY_CHUNK = 50;
const IN_CHUNK = 400; // Postgres `IN` list chunk size — comfortably under any practical limit
const LAST_SYNC_KEY = "performance.last_sync_at";
// Checkpoint for a full/incremental Jira search in progress — lets a sync
// that dies mid-pagination (Jira 5xx, function timeout) resume from the last
// successfully-ingested page on the next run instead of re-fetching (and
// re-transferring) the whole result set from page 1. Only helps when a retry
// uses the exact same (start, end, dateField) window; a shifted incremental
// window just starts fresh, same as before.
const JIRA_SYNC_CHECKPOINT_KEY = "performance.jira_sync_checkpoint";
// pruneHistory's DELETE scans jira_table_history in full (see below) — running
// it on every sync tick means its cost scales with total table size on every
// single sync, not with that sync's actual delta. Throttle it independent of
// sync cadence: once a day is plenty for a retention window measured in days.
const PRUNE_LAST_RUN_KEY = "performance.history_last_pruned_at";
const PRUNE_MIN_INTERVAL_MS = 24 * 60 * 60_000;

type JiraSyncCursor = {
  start: string;
  end: string | null;
  dateField: "created" | "updated";
  nextPageToken: string;
};

/** What a sync reports about status-history capture: the capture counts, plus the retry queue's size and what it gave up on. */
export type StatusHistorySyncSummary = Omit<CaptureSummary, "pending"> & { queued: number; abandoned: number };

export type SyncResult = {
  mode: "full" | "incremental";
  issuesSynced: number;
  usersUpserted: number;
  /** snapshots actually appended (changed or new issues) */
  rowsAppended: number;
  /** issues skipped because the latest snapshot was identical */
  rowsSkipped: number;
  /** superseded snapshots deleted by retention pruning */
  rowsPruned: number;
  backfilledIssues: number;
  statusesSynced: number;
  /** jira_issues rows whose description was written or changed (unchanged ones are not touched) */
  descriptionsUpdated: number;
  /** true when the search safety cap was hit — results incomplete */
  truncated: boolean;
  /** Status-history capture done during this sync (absent when switched off). `deferred` issues are retried by a later sync or the catch-up. */
  statusHistory?: StatusHistorySyncSummary;
  /** Present only when sprint/version metadata capture is switched on. */
  metadata?: MetadataStats;
};

/**
 * PRD §10.2 companion job `performance:sync-jira-statuses` — populate
 * jira_status.jira_reference_id from Jira so §6.5 reference-ID classification
 * and the §6.11 encoded chart parser can resolve status IDs.
 */
export async function syncJiraStatuses(creds: JiraCreds): Promise<number> {
  const statuses = await fetchJiraStatuses(creds);
  for (const s of statuses) {
    await syncDb().jiraStatus.upsert({
      where: { name: s.name },
      update: { jiraReferenceId: s.referenceId, statusCategory: s.categoryKey, deletedAt: null },
      create: { name: s.name, jiraReferenceId: s.referenceId, statusCategory: s.categoryKey },
    });
  }
  return statuses.length;
}

function personBlob(p: { accountId?: string; displayName?: string } | null): string | null {
  if (!p || (!p.accountId && !p.displayName)) return null;
  return JSON.stringify({ accountId: p.accountId ?? null, displayName: p.displayName ?? null });
}

function toDate(v: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toHistoryRow(issue: LiveJiraIssue, syncedAt: Date) {
  return {
    issuekey: issue.key,
    summary: issue.summary,
    createdDate: toDate(issue.created),
    updatedDate: toDate(issue.updated),
    resolvedDate: toDate(issue.resolutiondate),
    issuetype: issue.issueTypeName,
    status: issue.statusName,
    statusCategory: issue.statusCategoryKey,
    priority: issue.priorityName,
    severity: issue.severityName,
    project: issue.projectKey,
    service: issue.service,
    parent: issue.parentKey,
    parentSummary: issue.parentSummary,
    parentType: issue.parentType,
    labels: issue.labels.join(",") || null,
    storyPoints: issue.storyPoints,
    storyPointEstimate: issue.storyPointEstimate,
    assignee: personBlob(issue.assignee),
    engineerAssignee: personBlob(issue.engineer),
    testerAssignee: personBlob(issue.tester),
    owner: personBlob(issue.owner),
    reporter: issue.reporter?.displayName ?? null,
    sprint: issue.sprints.join(", ") || null,
    chartTimeInStatus: null, // durations come from the changelog endpoint on demand
    actualStart: toDate(issue.actualStart),
    actualEnd: toDate(issue.actualEnd),
    syncedAt,
  };
}

type HistoryRow = ReturnType<typeof toHistoryRow>;

type LinkEdge = { fromKey: string; toKey: string; linkType: string; outwardLabel: string; inwardLabel: string };

// Canonicalizes every issue's `rawLinks` into edges where `fromKey` is always
// the outward/"blocker" side and `toKey` the inward/"blocked" side, so the
// same physical link reported from either of its two issues collapses to one
// entry (Map key: fromKey\0toKey\0linkType).
function canonicalizeLinks(issues: LiveJiraIssue[]): Map<string, LinkEdge> {
  const out = new Map<string, LinkEdge>();
  for (const issue of issues) {
    for (const link of issue.rawLinks) {
      const fromKey = link.direction === "outward" ? issue.key : link.counterpartKey;
      const toKey = link.direction === "outward" ? link.counterpartKey : issue.key;
      out.set(`${fromKey}\0${toKey}\0${link.linkType}`, {
        fromKey,
        toKey,
        linkType: link.linkType,
        outwardLabel: link.outwardLabel,
        inwardLabel: link.inwardLabel,
      });
    }
  }
  return out;
}

// Reconciles jira_issue_links against this page's current link data. Links
// don't factor into `snapshotFingerprint` (a link changing on the other end
// of a relationship shouldn't append a spurious history snapshot of this
// issue), so this runs unconditionally per page rather than only for changed
// rows. Safe to fully reconcile from just this page: every existing row
// touching any key in the page was itself created from that same issue's
// (or its counterpart's) rawLinks on a previous sync, and a re-fetched issue
// always reports its complete current link list — so if a link is gone from
// this page's data, it's gone for real.
async function reconcileIssueLinksForPage(issues: LiveJiraIssue[], syncedAt: Date): Promise<void> {
  const pageKeys = issues.map((i) => i.key);
  if (pageKeys.length === 0) return;
  const wanted = canonicalizeLinks(issues);

  const existing: { id: number; fromKey: string; toKey: string; linkType: string }[] = [];
  for (let at = 0; at < pageKeys.length; at += IN_CHUNK) {
    const chunk = pageKeys.slice(at, at + IN_CHUNK);
    existing.push(
      ...(await syncDb().jiraIssueLink.findMany({
        where: { OR: [{ fromKey: { in: chunk } }, { toKey: { in: chunk } }] },
        select: { id: true, fromKey: true, toKey: true, linkType: true },
      }))
    );
  }

  const seen = new Set<string>();
  const toDelete: number[] = [];
  for (const row of existing) {
    const key = `${row.fromKey}\0${row.toKey}\0${row.linkType}`;
    if (wanted.has(key)) seen.add(key);
    else toDelete.push(row.id);
  }
  const toCreate = [...wanted.entries()]
    .filter(([key]) => !seen.has(key))
    .map(([, edge]) => ({ ...edge, syncedAt }));

  if (toDelete.length > 0) {
    await syncDb().jiraIssueLink.deleteMany({ where: { id: { in: toDelete } } });
  }
  if (toCreate.length > 0) {
    await syncDb().jiraIssueLink.createMany({ data: toCreate, skipDuplicates: true });
  }
}

// Comparable fingerprint of a snapshot — syncedAt/id excluded, so identical
// re-pulls are recognized and skipped instead of appended.
function snapshotFingerprint(r: {
  summary: string | null;
  createdDate: Date | null;
  updatedDate: Date | null;
  resolvedDate: Date | null;
  issuetype: string | null;
  status: string | null;
  statusCategory: string | null;
  priority: string | null;
  severity: string | null;
  project: string | null;
  service: string | null;
  parent: string | null;
  parentSummary: string | null;
  parentType: string | null;
  labels: string | null;
  storyPoints: number | null;
  storyPointEstimate: number | null;
  assignee: string | null;
  engineerAssignee: string | null;
  testerAssignee: string | null;
  owner: string | null;
  reporter: string | null;
  sprint: string | null;
  actualStart: Date | null;
  actualEnd: Date | null;
}): string {
  return JSON.stringify([
    r.summary, r.createdDate?.getTime() ?? null, r.updatedDate?.getTime() ?? null,
    r.resolvedDate?.getTime() ?? null, r.issuetype, r.status, r.statusCategory,
    r.priority, r.severity, r.project, r.storyPoints, r.storyPointEstimate, r.assignee,
    r.engineerAssignee, r.testerAssignee, r.owner, r.reporter, r.sprint,
    r.actualStart?.getTime() ?? null, r.actualEnd?.getTime() ?? null,
    r.service, r.parent, r.parentSummary, r.parentType, r.labels,
  ]);
}

/** Fingerprints of the current latest snapshot per issue key. */
async function latestFingerprints(keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let at = 0; at < keys.length; at += IN_CHUNK) {
    const chunk = keys.slice(at, at + IN_CHUNK);
    const maxIds = await syncDb().jiraTableHistory.groupBy({
      by: ["issuekey"],
      _max: { id: true },
      where: { issuekey: { in: chunk } },
    });
    const ids = maxIds.map((m) => m._max.id).filter((v): v is number => v != null);
    if (ids.length === 0) continue;
    const rows = await syncDb().jiraTableHistory.findMany({ where: { id: { in: ids } } });
    for (const row of rows) out.set(row.issuekey, snapshotFingerprint(row));
  }
  return out;
}

/**
 * Retention pruning: delete snapshots that are superseded (not the latest for
 * their issue key) and older than the retention window. The latest snapshot
 * per issue is always kept, whatever its age.
 */
export async function pruneHistory(): Promise<number> {
  const retentionDays = Number(await getSetting("performance.history_retention_days")) || 0;
  if (retentionDays <= 0) return 0;

  const lastPrunedAt = await getSetting<string>(PRUNE_LAST_RUN_KEY);
  const lastPrunedMs = lastPrunedAt ? new Date(lastPrunedAt).getTime() : NaN;
  if (Number.isFinite(lastPrunedMs) && Date.now() - lastPrunedMs < PRUNE_MIN_INTERVAL_MS) {
    return 0; // pruned recently enough — skip the full-table scan this tick
  }

  // `synced_at` is `timestamp without time zone` — bind a Date, not a raw
  // epoch-ms number, or Postgres rejects the comparison outright (42883:
  // "operator does not exist: timestamp without time zone < bigint"). This
  // silently failed on every sync tick, so retention pruning never ran.
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  const deleted = await syncDb().$executeRaw`
    DELETE FROM jira_table_history
    WHERE synced_at < ${cutoff}
      AND id NOT IN (SELECT MAX(id) FROM jira_table_history GROUP BY issuekey)
  `;
  await setSetting(PRUNE_LAST_RUN_KEY, new Date().toISOString());
  return deleted;
}

async function loadSyncCheckpoint(
  start: string,
  end: string | null,
  dateField: "created" | "updated"
): Promise<string | null> {
  const cursor = await getSetting<JiraSyncCursor | null>(JIRA_SYNC_CHECKPOINT_KEY);
  if (cursor && cursor.start === start && cursor.end === end && cursor.dateField === dateField) {
    return cursor.nextPageToken;
  }
  return null;
}

async function saveSyncCheckpoint(
  start: string,
  end: string | null,
  dateField: "created" | "updated",
  nextPageToken: string | null
): Promise<void> {
  const cursor: JiraSyncCursor | null = nextPageToken ? { start, end, dateField, nextPageToken } : null;
  await setSetting(JIRA_SYNC_CHECKPOINT_KEY, cursor);
}

/** Upsert the person dimension + append changed history rows for one page of
 * issues. Durable per page, so a checkpointed resume never re-does this.
 * `newKeys`/`updatedKeys` split `changedKeys` by whether the issue had any
 * prior snapshot at all — only the custom-JQL tool's per-batch summary
 * currently distinguishes these; the regular sync path ignores them. */
async function ingestIssuePage(
  issues: LiveJiraIssue[],
  syncedAt: Date
): Promise<{
  changedKeys: string[];
  newKeys: string[];
  updatedKeys: string[];
  skipped: number;
  personAccountIds: string[];
  /** descriptions written to jira_issues on this page */
  descriptionsUpdated: number;
  /** descriptions of issues that have no jira_issues row yet — apply with `applyPendingDescriptions` after the star-schema backfill */
  pendingDescriptions: DescriptionEntry[];
}> {
  const persons = new Map<string, string>();
  for (const issue of issues) {
    for (const p of [issue.assignee, issue.engineer, issue.tester, issue.owner, issue.reporter]) {
      if (p?.accountId) persons.set(p.accountId, p.displayName ?? p.accountId);
    }
  }
  for (const [accountId, name] of persons) {
    await syncDb().jiraUser.upsert({
      where: { jiraAccountId: accountId },
      update: { name, deletedAt: null, isActive: true },
      create: { jiraAccountId: accountId, name },
    });
  }

  const existing = await latestFingerprints(issues.map((i) => i.key));
  const rows: HistoryRow[] = [];
  const newKeys: string[] = [];
  const updatedKeys: string[] = [];
  let skipped = 0;
  for (const issue of issues) {
    const row = toHistoryRow(issue, syncedAt);
    if (existing.get(issue.key) === snapshotFingerprint(row)) {
      skipped++;
    } else {
      rows.push(row);
      if (existing.has(issue.key)) updatedKeys.push(issue.key);
      else newKeys.push(issue.key);
    }
  }
  for (let at = 0; at < rows.length; at += HISTORY_CHUNK) {
    await syncDb().jiraTableHistory.createMany({ data: rows.slice(at, at + HISTORY_CHUNK) });
  }

  await reconcileIssueLinksForPage(issues, syncedAt);

  // Descriptions bypass history + fingerprint on purpose (see descriptionStore.ts). Never fatal: a failure here must not fail the
  // sync or its checkpoint; the rows stay NULL ("not synced") and `npm run perf:backfill-descriptions` fills them.
  let descriptionsUpdated = 0;
  let pendingDescriptions: DescriptionEntry[] = [];
  try {
    const entries = issues.flatMap((i) => (i.description === undefined ? [] : [{ key: i.key, description: i.description }]));
    if (entries.length > 0) {
      const written = await writeDescriptions(entries);
      descriptionsUpdated = written.updated;
      pendingDescriptions = written.missing;
    }
  } catch (error) {
    console.warn("[jira] description write failed (sync continues; run perf:backfill-descriptions to fill):", error);
  }

  // Jira just returned these issues, so they exist: restore any that were flagged deleted. Only ever clears flags; a sync page that
  // OMITS an issue changes nothing (deletion is decided solely by the reconciliation job asking Jira). Never fatal.
  try {
    await markSeenInJira(issues.map((i) => i.key), syncedAt);
  } catch (error) {
    console.warn("[jira] could not clear deletion flags for returned issues (sync continues):", error);
  }

  return {
    changedKeys: rows.map((r) => r.issuekey),
    newKeys,
    updatedKeys,
    skipped,
    personAccountIds: [...persons.keys()],
    descriptionsUpdated,
    pendingDescriptions,
  };
}

/** Second chance for descriptions of brand-new issues, once the star-schema backfill has created their jira_issues rows. */
async function applyPendingDescriptions(pending: DescriptionEntry[]): Promise<number> {
  if (pending.length === 0) return 0;
  try {
    return (await writeDescriptions(pending)).updated;
  } catch (error) {
    console.warn("[jira] pending description write failed (run perf:backfill-descriptions to fill):", error);
    return 0;
  }
}

/**
 * Pull + ingest a Jira search, page by page: each page's persons/history rows
 * are written durably before the next page is fetched, and the pagination
 * cursor is checkpointed after every page. If this throws partway through
 * (Jira 5xx, function timeout), the next call with the same (start, end,
 * dateField) resumes from the last checkpointed page instead of re-fetching
 * everything already ingested.
 */
async function syncJiraIssues(
  actorUserId: number | null,
  creds: JiraCreds,
  mode: "full" | "incremental",
  scopeDesc: string,
  start: string,
  end: string | null,
  dateField: "created" | "updated"
): Promise<SyncResult> {
  // status dimension first — cheap, and the backfill's chart parser needs it
  let statusesSynced = 0;
  try {
    statusesSynced = await syncJiraStatuses(creds);
  } catch (error) {
    console.warn("Status sync failed (continuing with issue sync):", error);
  }

  const syncedAt = new Date();
  const resumeToken = await loadSyncCheckpoint(start, end, dateField);
  // Stage 3A. Off unless the setting is explicitly true: then nothing below changes (same fields requested, same requests, no writes).
  const capture = (await isMetadataCaptureEnabled()) ? createMetadataCapture(creds) : null;
  const personAccountIds = new Set<string>();
  const changedKeys: string[] = [];
  let issuesSynced = 0;
  let rowsAppended = 0;
  let rowsSkipped = 0;
  let descriptionsUpdated = 0;
  const pendingDescriptions: DescriptionEntry[] = [];
  // Status history (see statusHistoryCapture.ts): one shared request/time budget for the whole run.
  const captureOn = await isStatusHistoryCaptureEnabled();
  const statusHistory = emptyCaptureSummary();
  const pendingQueue = captureOn ? await loadPendingQueue() : []; // issues earlier runs could not finish (budget or Jira errors)
  const seenIds = new Set<string>(); // issues this run's pages already attempted
  const captureBudget = { requestsLeft: SYNC_CAPTURE_MAX_REQUESTS, deadlineAt: Date.now() + SYNC_CAPTURE_MAX_MS };

  const { truncated } = await fetchLiveIssues(creds, start, end, dateField, {
    resumeToken,
    extraFields: [DESCRIPTION_FIELD, ...(capture ? EXTRA_FIELDS : [])],
    onPage: async (pageIssues, nextPageToken) => {
      issuesSynced += pageIssues.length;
      const page = await ingestIssuePage(pageIssues, syncedAt);
      descriptionsUpdated += page.descriptionsUpdated;
      pendingDescriptions.push(...page.pendingDescriptions);
      // fetchLiveIssues keeps every issue of the run in memory; the description is the one large field and is persisted now.
      for (const issue of pageIssues) delete issue.description;
      if (capture) {
        // capturePage never throws; this guard is a second line so that a bug there can never fail the sync
        await capture.capturePage(pageIssues, syncedAt).catch((error) => console.warn("[jira-metadata] unexpected capture error:", error));
      }
      if (captureOn) {
        // Never throws and never fails the sync or its checkpoint: an issue it cannot finish stays without complete history and is retried.
        const candidates = pageIssues.flatMap((i) => (i.jiraIssueId ? [{ jiraIssueId: i.jiraIssueId, issueKey: i.key, projectKey: i.projectKey ?? null, updated: i.updated }] : []));
        for (const c of candidates) seenIds.add(c.jiraIssueId);
        mergeCaptureSummary(
          statusHistory,
          await captureStatusHistory(
            creds,
            candidates,
            captureBudget
          ).catch((error) => (console.warn("[status-history] unexpected capture error:", error), emptyCaptureSummary())) // second line: it never throws by contract
        );
      }
      rowsAppended += page.changedKeys.length;
      rowsSkipped += page.skipped;
      for (const key of page.changedKeys) changedKeys.push(key);
      for (const id of page.personAccountIds) personAccountIds.add(id);
      await saveSyncCheckpoint(start, end, dateField, nextPageToken);
    },
  });

  // Status history: retry what earlier runs could not finish with whatever budget is left (this run's pages come first), then save what
  // is still outstanding. The queue is what keeps budget exhaustion from leaving an issue uncaptured for good.
  let statusHistoryOut: StatusHistorySyncSummary | undefined;
  if (captureOn) {
    const drain = pendingQueue.filter((e) => !seenIds.has(e.jiraIssueId));
    if (drain.length > 0) {
      mergeCaptureSummary(
        statusHistory,
        await captureStatusHistory(creds, drain.map((e) => ({ jiraIssueId: e.jiraIssueId, issueKey: e.issueKey, projectKey: e.projectKey, updated: e.updated })), captureBudget).catch(
          (error) => (console.warn("[status-history] unexpected retry error:", error), emptyCaptureSummary())
        )
      );
    }
    const { queue, abandoned } = nextPendingQueue(pendingQueue, statusHistory.pending);
    if (queue.length > 0 || pendingQueue.length > 0) await savePendingQueue(queue);
    const { pending, ...counts } = statusHistory;
    void pending;
    statusHistoryOut = { ...counts, incompleteKeys: counts.incompleteKeys.slice(0, 20), queued: queue.length, abandoned };
  }

  // Rebuild the star schema only when something changed (flushes the cache)
  let backfilledIssues = 0;
  if (changedKeys.length > 0) {
    backfilledIssues = (await runBackfillFromHistory(actorUserId, { issueKeys: changedKeys })).issuesProcessed;
  }
  descriptionsUpdated += await applyPendingDescriptions(pendingDescriptions);

  const rowsPruned = await pruneHistory();
  await setSetting(LAST_SYNC_KEY, syncedAt.toISOString());
  await saveSyncCheckpoint(start, end, dateField, null); // done — clear the resume cursor
  const metadata = capture ? await capture.finish(syncedAt).catch((error) => (console.warn("[jira-metadata] unexpected finish error:", error), undefined)) : undefined;

  await syncDb().auditLog.create({
    data: {
      userId: actorUserId,
      action: "performance.jira_sync",
      details: JSON.stringify({
        mode,
        scope: scopeDesc,
        issuesSynced,
        rowsAppended,
        rowsSkipped,
        rowsPruned,
        descriptionsUpdated,
        usersUpserted: personAccountIds.size,
        statusesSynced,
        truncated,
        ...(statusHistoryOut ? { statusHistory: statusHistoryOut } : {}),
        ...(metadata ? { metadata } : {}),
      }),
    },
  });

  return {
    mode,
    issuesSynced,
    usersUpserted: personAccountIds.size,
    rowsAppended,
    rowsSkipped,
    rowsPruned,
    backfilledIssues,
    statusesSynced,
    descriptionsUpdated,
    truncated,
    ...(statusHistoryOut ? { statusHistory: statusHistoryOut } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

async function requireCreds(): Promise<JiraCreds> {
  const creds = await getJiraCreds();
  if (!creds) {
    throw new Error(
      "Jira is not configured — set the site URL, account email, and API token in Settings and enable the integration."
    );
  }
  await testJiraConnection(creds); // fail fast on bad credentials
  return creds;
}

// Only one Jira sync — cron, the local ticker, or a manual admin trigger —
// may run at a time. `runScheduledSyncIfDue`'s own gate (interval + last
// sync time) doesn't prevent overlap: it only checks *when* the last sync
// finished, so two invocations that both read "not due" before either has
// written a new `last_sync_at` can both proceed. `jira_sync_runs`' partial
// unique index on status='running' is the actual mutex; the interval gate
// above it is just about not syncing too often.
export class JiraSyncAlreadyRunningError extends Error {
  constructor() {
    super("A Jira sync is already running — try again shortly.");
    this.name = "JiraSyncAlreadyRunningError";
  }
}

// A run should never take this long (maxDuration is 300s on both sync
// routes); reap a "running" row older than this as abandoned by a
// crashed/killed process, so one bad run can't permanently block every sync
// after it.
const STALE_RUN_MS = 10 * 60_000;

async function reapStaleJiraSyncRuns(): Promise<void> {
  await syncDb().jiraSyncRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
    data: { status: "failed", finishedAt: new Date(), error: "orphaned: exceeded max run duration" },
  });
}

/** Wraps a sync with a jira_sync_runs row: acts as the concurrency lock (via
 * the partial unique index on status='running') and records start/finish/
 * error for every run, so a failed or timed-out sync leaves a diagnosable
 * trace instead of nothing. */
async function withJiraSyncRun(
  mode: "full" | "incremental",
  scopeDesc: string,
  trigger: "cron" | "manual",
  work: () => Promise<SyncResult>
): Promise<SyncResult> {
  await reapStaleJiraSyncRuns();
  let run: { id: number };
  const scope = `${trigger === "cron" ? "auto" : "manual"}:${scopeDesc}`;
  try {
    run = await syncDb().jiraSyncRun.create({
      data: { mode, scope, status: "running", startedAt: new Date() },
      select: { id: true },
    });
  } catch {
    // Unique-constraint violation on the partial index — another run holds it.
    throw new JiraSyncAlreadyRunningError();
  }
  try {
    const result = await work();
    await syncDb().jiraSyncRun.update({
      where: { id: run.id },
      data: { status: "success", finishedAt: new Date(), summary: JSON.stringify(result) },
    });
    return result;
  } catch (error) {
    await syncDb().jiraSyncRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt: new Date(), error: String(error).slice(0, 500) },
    });
    throw error;
  }
}

/** Full sync: pull all issues created since `startDate` from Jira. */
export async function runJiraSync(
  actorUserId: number | null,
  startDate: string,
  trigger: "cron" | "manual" = "manual"
): Promise<SyncResult> {
  const scopeDesc = `created >= ${startDate}`;
  return withJiraSyncRun("full", scopeDesc, trigger, async () => {
    const creds = await requireCreds();
    return syncJiraIssues(actorUserId, creds, "full", scopeDesc, startDate, null, "created");
  });
}

/**
 * Incremental sync: pull issues *updated* in at least the last 3 days
 * (Hobby cron is once daily, so a minutes-since-last-sync window would miss
 * yesterday). Widens with the actual gap, then falls back to a 14-day
 * created-since pull when nothing has synced yet or the gap exceeds a week.
 */
export async function runIncrementalJiraSync(
  actorUserId: number | null,
  trigger: "cron" | "manual" = "cron"
): Promise<SyncResult> {
  const lastSyncAt = await getSetting<string>(LAST_SYNC_KEY);
  const window = jiraSyncWindow(lastSyncAt || null);
  if (window.mode === "full") {
    return runJiraSync(actorUserId, window.start, trigger);
  }
  const scopeDesc = `updated >= ${window.start}`;
  return withJiraSyncRun("incremental", scopeDesc, trigger, async () => {
    const creds = await requireCreds();
    return syncJiraIssues(actorUserId, creds, "incremental", scopeDesc, window.start, null, "updated");
  });
}

// ---- Admin "custom JQL" sync tool (Settings → Atlassian) ----
// A separate, user-driven sibling to the date-scoped sync above: one HTTP
// call per Jira results page ("batch"), rather than one call looping to
// exhaustion internally, so the client can render live batch-by-batch
// progress without any SSE/polling infrastructure. Feeds the same
// jira_table_history/JiraIssue/jira_issue_links tables via the same
// ingestIssuePage + runBackfillFromHistory pair the regular sync uses, and
// shares the same jira_sync_runs single-flight mutex (mode: "custom") —
// deliberately not an independent lock, since two processes writing the
// same tables concurrently is the actual hazard being guarded against.

export type CustomJqlRunSummary = {
  jql: string;
  batchIndex: number;
  totalProcessed: number;
  newIssues: number;
  updatedIssues: number;
  expectedTotal: number | null;
  errors: string[];
};

function readCustomJqlSummary(raw: string | null): CustomJqlRunSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as CustomJqlRunSummary) : null;
  } catch {
    return null;
  }
}

/** Starts a new custom-JQL run row (status "running") and returns its id.
 * Throws `JiraSyncAlreadyRunningError` if the regular sync/backfill/cron or
 * another custom-JQL run currently holds the shared mutex. */
export async function startCustomJqlSyncRun(jql: string, expectedTotal: number | null): Promise<{ runId: number }> {
  await reapStaleJiraSyncRuns();
  const initialSummary: CustomJqlRunSummary = {
    jql, batchIndex: -1, totalProcessed: 0, newIssues: 0, updatedIssues: 0, expectedTotal, errors: [],
  };
  try {
    const run = await syncDb().jiraSyncRun.create({
      data: {
        mode: "custom",
        scope: `manual:${jql}`,
        status: "running",
        startedAt: new Date(),
        summary: JSON.stringify(initialSummary),
      },
      select: { id: true },
    });
    return { runId: run.id };
  } catch {
    // Unique-constraint violation on the partial index — another run holds it.
    throw new JiraSyncAlreadyRunningError();
  }
}

export type CustomJqlBatchArgs = {
  runId: number;
  jql: string;
  batchSize: number;
  maxIssues: number;
  cursor: string | null;
  actorUserId: number | null;
};

export type CustomJqlBatchResult = CustomJqlRunSummary & {
  runId: number;
  done: boolean;
  nextCursor: string | null;
  batchProcessed: number;
  batchNew: number;
  batchUpdated: number;
  deletedIssues: "skipped";
};

/** Processes exactly one Jira results page for an in-progress custom-JQL
 * run: fetches it, ingests it through the same pipeline the regular sync
 * uses, updates the run row's running-totals summary, and reports whether
 * the run is done (no more pages, an empty page, or `maxIssues` reached). */
export async function runCustomJqlSyncBatch(args: CustomJqlBatchArgs): Promise<CustomJqlBatchResult> {
  const run = await syncDb().jiraSyncRun.findUniqueOrThrow({ where: { id: args.runId } });
  const prev = readCustomJqlSummary(run.summary) ?? {
    jql: args.jql, batchIndex: -1, totalProcessed: 0, newIssues: 0, updatedIssues: 0,
    expectedTotal: null, errors: [],
  };

  const creds = await requireCreds();
  const syncedAt = new Date();
  const errors = [...prev.errors];
  let page: { issues: LiveJiraIssue[]; nextPageToken: string | null };
  try {
    page = await fetchRawJqlPage(creds, args.jql, {
      maxResults: args.batchSize,
      pageToken: args.cursor,
      extraFields: [DESCRIPTION_FIELD],
    });
  } catch (error) {
    errors.push(String(error).slice(0, 500));
    page = { issues: [], nextPageToken: null };
  }

  let batchNew = 0;
  let batchUpdated = 0;
  if (page.issues.length > 0) {
    try {
      const ingested = await ingestIssuePage(page.issues, syncedAt);
      batchNew = ingested.newKeys.length;
      batchUpdated = ingested.updatedKeys.length;
      if (ingested.changedKeys.length > 0) {
        await runBackfillFromHistory(args.actorUserId, { issueKeys: ingested.changedKeys });
      }
      await applyPendingDescriptions(ingested.pendingDescriptions);
    } catch (error) {
      errors.push(String(error).slice(0, 500));
    }
  }

  const batchProcessed = page.issues.length;
  const totalProcessed = prev.totalProcessed + batchProcessed;
  const done = !page.nextPageToken || batchProcessed === 0 || totalProcessed >= args.maxIssues;

  const summary: CustomJqlRunSummary = {
    jql: args.jql,
    batchIndex: prev.batchIndex + 1,
    totalProcessed,
    newIssues: prev.newIssues + batchNew,
    updatedIssues: prev.updatedIssues + batchUpdated,
    expectedTotal: prev.expectedTotal,
    errors,
  };
  await syncDb().jiraSyncRun.update({
    where: { id: args.runId },
    data: { summary: JSON.stringify(summary) },
  });

  return {
    ...summary,
    runId: args.runId,
    done,
    nextCursor: done ? null : page.nextPageToken,
    batchProcessed,
    batchNew,
    batchUpdated,
    deletedIssues: "skipped",
  };
}

/** Marks a custom-JQL run row finished. Called once the client's batch loop
 * reports `done`. */
export async function finishCustomJqlSyncRun(runId: number, success: boolean): Promise<void> {
  await syncDb().jiraSyncRun.update({
    where: { id: runId },
    data: { status: success ? "success" : "failed", finishedAt: new Date() },
  });
}
