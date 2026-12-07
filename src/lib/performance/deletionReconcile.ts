import { getSetting, setSetting } from "@/lib/settings";
import { getPerfConfig } from "./config";
import { acquireLease, applyVerdicts, countQueue, firstSightingKeys, pickBatch, releaseLease } from "./deletionStore";
import { classifyKeys, createJiraProbe, type JiraProbe } from "./jiraExistence";
import { getJiraCreds } from "./jira";

// Deleted-issue reconciliation: an independent job that ASKS JIRA whether issues still exist. It never infers deletion from what a
// sync returned (a sync's search is paged, windowed by date, and silently omits anything it could not see).
//
// Safety rules, all enforced here or in jiraExistence/deletionStore:
//   * "missing" needs: absent from a batch search + 404 on the direct lookup + Browse permission shown on the project.
//   * Two sightings: the first only records `jira_missing_since`; deletion is confirmed by a LATER check (>= confirmAfter) that again
//     finds it missing. A single bad answer cannot delete anything.
//   * Unverifiable answers (timeout, 429, 5xx, 401/403, no permission) write nothing. A 401/403 stops the run.
//   * Majority guard: a batch where most issues look missing is treated as a probable Jira/permission problem, not a mass deletion.
//   * Per-run cap on newly confirmed deletions.
//   * Nothing is ever deleted: only three flag columns change. A returning issue is restored the same way it was flagged.
//   * Resumable and idempotent: verified issues leave the queue; re-running continues with the rest and repeats nothing.

export type ReconcileOptions = {
  batchSize?: number; // 1..100, default 50
  delayMs?: number; // pause between batches, default 300
  maxMs?: number; // stop starting batches after this long
  limit?: number; // stop after this many issues
  dryRun?: boolean; // ask Jira, write nothing
  allTypes?: boolean; // default: the tracker's bug/defect types only
  projects?: string[]; // limit to these project keys (default: every project)
  trackerTypes?: string[];
  afterId?: number; // resume point (dry runs, which cannot use the verified-at queue)
  staleAfterHours?: number; // re-verify an issue after this long, default 168 (7 days)
  recheckMissingAfterHours?: number; // a "missing once" issue is asked again after this long, default 6
  confirmAfterHours?: number; // second sighting must be at least this long after the first, default 24
  maxNewDeleted?: number; // per-run cap on newly confirmed deletions, default 200
  /** circuit breaker: stop the run when it sees more missing-but-not-yet-confirmed issues than this (default max(25, 1% of the queue)) */
  maxNewMissingPerRun?: number;
  /**
   * Allow a repeatedly-missing issue to be marked deleted by the job itself (second sighting >= confirmAfterHours later).
   * DEFAULT FALSE: deletion is then only ever set by an administrator, and repeatedly-missing issues stay "potentially deleted".
   */
  autoConfirm?: boolean;
  now?: Date;
  probe?: JiraProbe;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (s: ReconcileSummary) => void;
};

export type ReconcileSummary = {
  dryRun: boolean;
  queueAtStart: number;
  checked: number;
  exists: number;
  restored: string[];
  firstSighting: string[];
  waiting: string[];
  confirmedDeleted: string[];
  capped: string[];
  /** issues Jira now knows under a different key (flagged moved: jira_moved_to_key set, and jira_deleted_at so reports exclude the stale row) */
  moved: string[];
  /** the first of them with their new key, for review */
  movedSample: { key: string; to: string }[];
  /** issues the run could not judge, by reason (count) — none of these were changed */
  unverifiable: number;
  unverifiableSample: { key: string; reason: string }[];
  /** batches whose "missing" answers were held back by the majority guard */
  suspiciousBatches: number;
  aborted: string | null;
  /** set when the run found an implausible number of NEW missing issues and stopped itself; nothing from that batch was recorded */
  anomaly: string | null;
  /** FIRST sightings this run found (issues newly missing): what the breaker watches. Re-checks of existing candidates do not count. */
  newMissing: number;
  /** candidates this run saw missing (first sightings + re-checks): the review backlog it touched */
  pendingReview: number;
  lastId: number;
  completed: boolean;
};

const HOUR = 3_600_000;
const SAMPLE = 25;
const MOVED_SAMPLE = 500; // a dry run's review list: moved issues are positive findings, so keep them all (the saved state is capped to match)
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runDeletionReconcile(creds: Parameters<typeof createJiraProbe>[0] | null, opts: ReconcileOptions = {}): Promise<ReconcileSummary> {
  const batchSize = Math.min(100, Math.max(1, Math.floor(opts.batchSize ?? 50)));
  const delayMs = Math.max(0, opts.delayMs ?? 300);
  const limit = opts.limit && opts.limit > 0 ? Math.floor(opts.limit) : Infinity;
  const now = opts.now ?? new Date();
  const allTypes = opts.allTypes ?? false;
  const types = opts.trackerTypes ?? [];
  const sleep = opts.sleep ?? defaultSleep;
  const dryRun = opts.dryRun ?? false;
  if (!allTypes && types.length === 0) throw new Error("No bug/defect issue types configured; pass allTypes to reconcile every type.");
  const probe = opts.probe ?? (creds ? createJiraProbe(creds) : null);
  if (!probe) throw new Error("Jira credentials are required");

  const staleBefore = new Date(now.getTime() - (opts.staleAfterHours ?? 168) * HOUR);
  const recheckMissingBefore = new Date(now.getTime() - (opts.recheckMissingAfterHours ?? 6) * HOUR);
  const confirmAfterMs = (opts.confirmAfterHours ?? 24) * HOUR;
  const maxNewDeleted = opts.maxNewDeleted ?? 200;
  const base = { allTypes, types, staleBefore, recheckMissingBefore, projects: opts.projects };

  const s: ReconcileSummary = {
    dryRun, queueAtStart: await countQueue({ ...base, afterId: opts.afterId ?? 0 }), checked: 0, exists: 0, restored: [], firstSighting: [],
    waiting: [], confirmedDeleted: [], capped: [], moved: [], movedSample: [], unverifiable: 0, unverifiableSample: [], suspiciousBatches: 0, aborted: null, anomaly: null, newMissing: 0, pendingReview: 0,
    lastId: opts.afterId ?? 0, completed: false,
  };

  const startedAt = Date.now();
  for (;;) {
    if (opts.maxMs !== undefined && Date.now() - startedAt >= opts.maxMs) break;
    const take = Math.min(batchSize, limit - s.checked);
    if (take <= 0) break;
    const rows = await pickBatch({ ...base, afterId: s.lastId, take });
    if (rows.length === 0) {
      s.completed = true;
      break;
    }
    const keys = rows.map((r) => r.issue_key);
    s.lastId = rows[rows.length - 1].id; // advance first: an unverifiable batch must not be retried forever within one run
    s.checked += rows.length;

    const { verdicts, aborted } = await classifyKeys(keys, probe);
    const exists = keys.filter((k) => verdicts.get(k)?.kind === "exists");
    const movedTo = new Map<string, string>();
    for (const k of keys) {
      const v = verdicts.get(k);
      if (v?.kind === "moved") movedTo.set(k, v.to);
    }
    let missing = keys.filter((k) => verdicts.get(k)?.kind === "missing");

    // Majority guard: most of a decent-sized batch NEWLY "missing" at once smells like a Jira or permission problem, not a purge. It looks only
    // at first sightings. A key already recorded as missing on an earlier run is a re-confirmation: it still needs a fresh 404, proof of Browse
    // permission and the minimum interval (all enforced above and in applyVerdicts), and a queue that holds nothing but such keys is not a flood.
    const firstSeen = await firstSightingKeys(missing);
    if (firstSeen.size >= 10 && firstSeen.size > keys.length / 2) {
      s.suspiciousBatches++;
      for (const k of missing) verdicts.set(k, { kind: "unverifiable", reason: "most of the batch looked missing at once; held back as suspicious" });
      missing = [];
    }

    // Circuit breaker across the whole run: a handful of newly missing issues is normal, a flood is a Jira/permission/scope problem. Hold the
    // batch's missing answers back, stop, and let the caller raise an alert. (Per-batch majority guard above cannot see a flood
    // spread thinly over many batches.)
    const cap = opts.maxNewMissingPerRun ?? Math.max(25, Math.ceil(s.queueAtStart * 0.01));
    const fresh = missing.filter((k) => firstSeen.has(k)).length;
    if (s.newMissing + fresh > cap) {
      s.anomaly = `${s.newMissing + fresh} newly missing issues in one run (limit ${cap}); stopped for review, nothing from this batch was recorded`;
      for (const k of missing) verdicts.set(k, { kind: "unverifiable", reason: "held back: anomaly breaker tripped" });
      missing = [];
    } else {
      s.newMissing += fresh;
    }

    const applied = await applyVerdicts(exists, missing, { now, confirmAfterMs, maxNewDeleted, alreadyConfirmedThisRun: s.confirmedDeleted.length, dryRun, autoConfirm: opts.autoConfirm === true, moved: movedTo });
    s.exists += exists.length;
    s.restored.push(...applied.restored);
    s.firstSighting.push(...applied.firstSighting);
    s.waiting.push(...applied.waiting);
    s.pendingReview += applied.firstSighting.length + applied.waiting.length;
    s.confirmedDeleted.push(...applied.confirmedDeleted);
    s.capped.push(...applied.capped);
    s.moved.push(...applied.moved);
    for (const k of applied.moved) if (s.movedSample.length < MOVED_SAMPLE) s.movedSample.push({ key: k, to: movedTo.get(k) ?? "" });
    for (const k of keys) {
      const v = verdicts.get(k);
      if (v?.kind === "unverifiable") {
        s.unverifiable++;
        if (s.unverifiableSample.length < SAMPLE) s.unverifiableSample.push({ key: k, reason: v.reason });
      }
    }

    opts.onProgress?.({ ...s });
    if (s.anomaly) break;
    if (aborted) {
      s.aborted = aborted;
      break;
    }
    if (delayMs > 0) await sleep(delayMs);
  }
  return s;
}

// ---------------------------------------------------------------------------------------------------------------- cron tick

export const MODE_KEY = "performance.deleted_issue_reconcile"; // "off" (default) | "dry_run" | "on"
export const DRY_RUN_STATE_KEY = "performance.deleted_issue_reconcile_dry_run";
export const LEASE_KEY = "performance.deleted_issue_reconcile_lease"; // overlap guard, expires on its own
export const LAST_RUN_KEY = "performance.deleted_issue_reconcile_last"; // summary of the last run + a short history, any mode
export const AUTO_CONFIRM_KEY = "performance.deleted_issue_reconcile_auto_confirm"; // true = the job may mark repeatedly-missing issues deleted itself (default: no)
export const ALERT_KEY = "performance.deleted_issue_reconcile_alert"; // set when the breaker trips; halts "on" until an operator deletes it
export const FOCUS_KEY = "performance.deleted_issue_reconcile_focus"; // optional: limit the job to some projects (all issue types) with its own thresholds
export const RECONCILE_BUDGET_MS = 60_000;
const RECENT_RUNS = 48;
export type ReconcileMode = "off" | "dry_run" | "on";

/**
 * `performance.deleted_issue_reconcile_focus`: make the job verify EVERY issue type of just these projects, with its own thresholds. Meant for
 * a deliberate data-correctness pass (e.g. the projects a team is focused on); delete the setting to go back to the default scope (bug/defect
 * types of every project). An invalid value is ignored, never half-applied.
 */
export type FocusConfig = {
  projects: string[];
  /** let the job itself flag a repeatedly-missing issue as deleted (second sighting >= confirmAfterHours later) */
  autoConfirm?: boolean;
  confirmAfterHours?: number;
  recheckMissingAfterHours?: number;
  /** the anomaly breaker: newly missing issues tolerated in one run before it stops (default max(25, 1% of the queue)) */
  maxNewMissingPerRun?: number;
  maxNewDeleted?: number;
  batchSize?: number;
};

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const clampNum = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);

export function parseFocus(raw: unknown): FocusConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.projects) || r.projects.length === 0 || r.projects.length > 50) return null;
  if (!r.projects.every((p) => typeof p === "string" && PROJECT_KEY.test(p))) return null;
  return {
    projects: [...new Set((r.projects as string[]).map((p) => p.toUpperCase()))],
    autoConfirm: typeof r.autoConfirm === "boolean" ? r.autoConfirm : undefined,
    confirmAfterHours: clampNum(r.confirmAfterHours, 0, 720),
    recheckMissingAfterHours: clampNum(r.recheckMissingAfterHours, 0, 720),
    maxNewMissingPerRun: clampNum(r.maxNewMissingPerRun, 1, 100_000),
    maxNewDeleted: clampNum(r.maxNewDeleted, 1, 100_000),
    batchSize: clampNum(r.batchSize, 1, 100),
  };
}

export type DryRunState = {
  afterId: number;
  checked: number;
  /** keys Jira reported missing (a real run would record them as "missing once") */
  missing: string[];
  /** keys Jira now knows under another key (a real run would flag them moved) */
  moved?: { key: string; to: string }[];
  unverifiable: number;
  suspiciousBatches: number;
  startedAt: string;
  completedAt: string | null;
  aborted: string | null;
};

export type ReconcileTickOutcome = { ran: boolean; reason: string; summary?: ReconcileSummary };

export type LastRun = {
  at: string;
  mode: ReconcileMode;
  durationMs: number;
  reason: string;
  queueAtStart: number;
  checked: number;
  exists: number;
  restored: number;
  newMissing: number;
  pendingReview: number;
  firstSighting: number;
  confirmedDeleted: number;
  capped: number;
  /** issues flagged moved to another key by this run */
  moved: number;
  unverifiable: number;
  suspiciousBatches: number;
  aborted: string | null;
  anomaly: string | null;
  completed: boolean;
  /** keys first seen missing or confirmed deleted by this run (capped), for review */
  newMissingSample: string[];
};
export type LastRunRecord = { last: LastRun; recent: Pick<LastRun, "at" | "mode" | "durationMs" | "checked" | "newMissing" | "confirmedDeleted" | "moved" | "restored" | "unverifiable" | "aborted" | "anomaly">[] };

export type AlertState = { at: string; reason: string; newMissing: number; sample: string[] };

/** Persisted in every mode so an operator can answer "did it run, how far did it get, what did it find" from one row. */
async function recordRun(mode: ReconcileMode, now: Date, durationMs: number, out: ReconcileTickOutcome): Promise<void> {
  const s = out.summary;
  if (!s) return;
  const last: LastRun = {
    at: now.toISOString(), mode, durationMs, reason: out.reason, queueAtStart: s.queueAtStart, checked: s.checked, exists: s.exists,
    restored: s.restored.length, newMissing: s.newMissing, pendingReview: s.pendingReview, firstSighting: s.firstSighting.length, confirmedDeleted: s.confirmedDeleted.length,
    capped: s.capped.length, moved: s.moved.length, unverifiable: s.unverifiable, suspiciousBatches: s.suspiciousBatches, aborted: s.aborted, anomaly: s.anomaly,
    completed: s.completed, newMissingSample: [...s.firstSighting, ...s.confirmedDeleted, ...s.movedSample.map((m) => `${m.key} -> ${m.to}`)].slice(0, 50),
  };
  const prev = await getSetting<LastRunRecord | null>(LAST_RUN_KEY);
  const compact = { at: last.at, mode, durationMs, checked: last.checked, newMissing: last.newMissing, confirmedDeleted: last.confirmedDeleted, moved: last.moved, restored: last.restored, unverifiable: last.unverifiable, aborted: last.aborted, anomaly: last.anomaly };
  await setSetting(LAST_RUN_KEY, { last, recent: [...(prev?.recent ?? []), compact].slice(-RECENT_RUNS) } satisfies LastRunRecord);
}

/**
 * One bounded pass for the hourly cron. Ships OFF: it does nothing until `performance.deleted_issue_reconcile` is set to
 * "dry_run" (asks Jira, writes nothing, accumulates findings in `performance.deleted_issue_reconcile_dry_run`) or "on".
 *
 * Operational guards: a lease stops two passes overlapping; every pass saves its summary (+ recent history) to
 * `performance.deleted_issue_reconcile_last`; if the anomaly breaker trips in "on" mode the pass raises
 * `performance.deleted_issue_reconcile_alert` and the job stays halted until an operator reviews and deletes that setting.
 */
export async function runDeletionReconcileTick(opts: { now?: Date; maxMs?: number; probe?: JiraProbe; delayMs?: number; mode?: ReconcileMode; maxNewMissingPerRun?: number; autoConfirm?: boolean } = {}): Promise<ReconcileTickOutcome> {
  const now = opts.now ?? new Date();
  const raw = opts.mode ?? (await getSetting<string>(MODE_KEY));
  const mode: ReconcileMode = raw === "on" || raw === "dry_run" ? raw : "off";
  if (mode === "off") return { ran: false, reason: "off" };

  if (mode === "on") {
    const alert = await getSetting<AlertState | null>(ALERT_KEY);
    if (alert) return { ran: false, reason: `halted by an anomaly alert from ${alert.at}: ${alert.reason}. Review it, then delete the setting ${ALERT_KEY} to resume` };
  }

  const creds = opts.probe ? null : await getJiraCreds();
  if (!opts.probe && !creds) return { ran: false, reason: "Jira not configured" };

  const maxMs = opts.maxMs ?? RECONCILE_BUDGET_MS;
  let leased = false;
  try {
    leased = await acquireLease(LEASE_KEY, maxMs + 180_000);
  } catch (error) {
    return { ran: false, reason: `could not take the run lease: ${String(error).slice(0, 120)}` };
  }
  if (!leased) return { ran: false, reason: "another reconcile run is in progress" };

  const startedAt = Date.now();
  try {
    const cfg = await getPerfConfig();
    const rawFocus = await getSetting<unknown>(FOCUS_KEY);
    const focus = parseFocus(rawFocus);
    if (rawFocus && !focus) console.warn(`[cron] ${FOCUS_KEY} is set but invalid; ignoring it (default scope)`);
    const common = {
      delayMs: opts.delayMs ?? 300,
      maxMs,
      trackerTypes: [...cfg.bugIssueTypeNames, ...cfg.defectIssueTypeNames],
      now,
      probe: opts.probe,
      maxNewMissingPerRun: opts.maxNewMissingPerRun ?? focus?.maxNewMissingPerRun,
      autoConfirm: opts.autoConfirm ?? focus?.autoConfirm ?? (await getSetting<boolean>(AUTO_CONFIRM_KEY)) === true,
      ...(focus
        ? {
            allTypes: true,
            projects: focus.projects,
            ...(focus.confirmAfterHours !== undefined ? { confirmAfterHours: focus.confirmAfterHours } : {}),
            ...(focus.recheckMissingAfterHours !== undefined ? { recheckMissingAfterHours: focus.recheckMissingAfterHours } : {}),
            ...(focus.maxNewDeleted !== undefined ? { maxNewDeleted: focus.maxNewDeleted } : {}),
            ...(focus.batchSize !== undefined ? { batchSize: focus.batchSize } : {}),
          }
        : {}),
    };
    const out = mode === "dry_run" ? await dryRunPass(creds, common, now) : await livePass(creds, common, now);
    await recordRun(mode, now, Date.now() - startedAt, out).catch((error) => console.warn("[cron] could not save the reconcile summary:", error));
    return out;
  } finally {
    await releaseLease(LEASE_KEY).catch((error) => console.warn("[cron] could not release the reconcile lease (it expires on its own):", error));
  }
}

type Common = NonNullable<Parameters<typeof runDeletionReconcile>[1]>;

async function dryRunPass(creds: Parameters<typeof runDeletionReconcile>[0], common: Common, now: Date): Promise<ReconcileTickOutcome> {
  const prev = await getSetting<DryRunState | null>(DRY_RUN_STATE_KEY);
  if (prev?.completedAt) return { ran: false, reason: "dry run complete; findings are in the " + DRY_RUN_STATE_KEY + " setting" };
  const state: DryRunState = prev ?? { afterId: 0, checked: 0, missing: [], unverifiable: 0, suspiciousBatches: 0, startedAt: now.toISOString(), completedAt: null, aborted: null };
  // A dry run never verifies anything, so everything counts as "due"; its own cursor walks the table once.
  const summary = await runDeletionReconcile(creds, { ...common, dryRun: true, afterId: state.afterId, staleAfterHours: 0, recheckMissingAfterHours: 0 });
  const next: DryRunState = {
    afterId: summary.lastId,
    checked: state.checked + summary.checked,
    missing: [...state.missing, ...summary.firstSighting, ...summary.waiting, ...summary.confirmedDeleted].slice(0, 500),
    moved: [...(state.moved ?? []), ...summary.movedSample].slice(0, 500),
    unverifiable: state.unverifiable + summary.unverifiable,
    suspiciousBatches: state.suspiciousBatches + summary.suspiciousBatches,
    startedAt: state.startedAt,
    completedAt: summary.completed ? now.toISOString() : null,
    aborted: summary.aborted ?? summary.anomaly,
  };
  await setSetting(DRY_RUN_STATE_KEY, next);
  console.log(`[cron] deleted-issue reconcile (dry run): ${next.checked} checked so far, ${next.missing.length} missing, ${(next.moved ?? []).length} moved, ${next.unverifiable} unverifiable${summary.completed ? " — complete" : ""}${summary.anomaly ? ` — ANOMALY: ${summary.anomaly}` : ""}`);
  return { ran: true, reason: summary.anomaly ? `anomaly: ${summary.anomaly}` : summary.completed ? "dry run complete" : "dry run continues next tick", summary };
}

async function livePass(creds: Parameters<typeof runDeletionReconcile>[0], common: Common, now: Date): Promise<ReconcileTickOutcome> {
  const summary = await runDeletionReconcile(creds, common);
  if (summary.anomaly) {
    const alert: AlertState = { at: now.toISOString(), reason: summary.anomaly, newMissing: summary.newMissing, sample: [...summary.firstSighting, ...summary.confirmedDeleted].slice(0, 25) };
    await setSetting(ALERT_KEY, alert);
    console.error(`[cron] deleted-issue reconcile HALTED by the anomaly breaker: ${summary.anomaly}. Review, then delete the setting ${ALERT_KEY} to resume.`);
  }
  if (summary.checked > 0) {
    console.log(
      `[cron] deleted-issue reconcile: ${summary.checked} checked, ${summary.exists} exist, ${summary.restored.length} restored, ` +
        `${summary.firstSighting.length} missing once, ${summary.confirmedDeleted.length} confirmed deleted, ${summary.moved.length} moved, ${summary.unverifiable} unverifiable` +
        (summary.aborted ? ` — ABORTED: ${summary.aborted}` : "") + (summary.suspiciousBatches ? ` — ${summary.suspiciousBatches} suspicious batch(es) held back` : "")
    );
  }
  const reason = summary.anomaly ? `halted by anomaly: ${summary.anomaly}` : summary.aborted ? `aborted: ${summary.aborted}` : summary.completed ? "queue empty" : "time budget used, continues next tick";
  return { ran: true, reason, summary };
}
