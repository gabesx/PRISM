import { Prisma } from "@prisma/client";
import { syncDb } from "@/lib/db";

// The jira_* timestamp columns are `timestamp without time zone` holding UTC (that is what Prisma reads and writes). A raw-SQL Date
// parameter is sent as timestamptz and PostgreSQL would convert it using the SESSION time zone, shifting the stored value by the
// server's UTC offset. Pinning the conversion to UTC makes raw writes and comparisons agree with Prisma on any server.
export const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz at time zone 'UTC')`;

// Database side of Jira deletion tracking. Only touches jira_issues.jira_deleted_at / jira_verified_at / jira_missing_since — never
// deleted_at (that one means "archived: absent from raw history"), never an issue's data, relationships or history.
//
// State machine per issue (all transitions are driven by an authoritative Jira answer, never by an omission from a sync page):
//   exists  -> active:  verified=now, missing_since=NULL, jira_deleted_at=NULL, jira_moved_to_key=NULL (this is also how a returning issue is restored)
//   missing -> first sighting:  missing_since=now, verified=now                      (NOT deleted yet)
//           -> later sighting >= confirmAfter after missing_since:  jira_deleted_at=now (CONFIRMED deleted) ONLY when auto-confirm is
//              enabled (off by default: the issue then stays a "potentially deleted" candidate for an administrator to confirm)
//   moved   -> Jira answered this key with an issue under a DIFFERENT key: jira_moved_to_key=<new key>, jira_deleted_at=now (so every report that
//              excludes deleted issues excludes this stale row; the issue itself lives on under its new key), verified=now, missing_since=NULL.
//              Positive evidence from Jira, so one sighting is enough. Reversible exactly like a deletion (exists / sync / admin restore).
//   unverifiable (timeout, 403, 429, 5xx, no Browse permission, ...) -> nothing is written at all

export type VerdictKind = "exists" | "missing";

export type CandidateRow = { id: number; issue_key: string };

export type PickOptions = {
  afterId: number;
  take: number;
  allTypes: boolean;
  types: string[];
  staleBefore: Date;
  recheckMissingBefore: Date;
  /** limit the queue to these project keys (the part of the issue key before the dash); undefined = every project */
  projects?: string[];
};

/**
 * The reconciliation queue: live (not archived) issues never verified, verified longer ago than the staleness window, or currently
 * "missing once" and due another look. Issues an administrator marked deleted are EXCLUDED (they are no longer checked); a returning
 * issue is noticed by the normal sync (`markSeenInJira`) or restored by an administrator.
 * Verifying an issue takes it out of the queue, so a run is resumable without a stored cursor and a finished cycle is empty.
 */
export async function pickBatch(o: PickOptions): Promise<CandidateRow[]> {
  return syncDb().$queryRaw<CandidateRow[]>`
    select ji.id, ji.issue_key from jira_issues ji
    where ji.deleted_at is null and ji.jira_deleted_at is null and ji.id > ${o.afterId}
      and (${o.allTypes} or ji.issue_type_id in (select id from jira_issue_types where name = any(${o.types}::text[])))
      and (${o.projects === undefined} or split_part(ji.issue_key, '-', 1) = any(${o.projects ?? []}::text[]))
      and (ji.jira_verified_at is null or ji.jira_verified_at < ${ts(o.staleBefore)}
           or (ji.jira_missing_since is not null and ji.jira_verified_at < ${ts(o.recheckMissingBefore)}))
    order by ji.id limit ${o.take}`;
}

export async function countQueue(o: Omit<PickOptions, "take">): Promise<number> {
  const [r] = await syncDb().$queryRaw<{ n: bigint }[]>`
    select count(*) n from jira_issues ji
    where ji.deleted_at is null and ji.jira_deleted_at is null and ji.id > ${o.afterId}
      and (${o.allTypes} or ji.issue_type_id in (select id from jira_issue_types where name = any(${o.types}::text[])))
      and (${o.projects === undefined} or split_part(ji.issue_key, '-', 1) = any(${o.projects ?? []}::text[]))
      and (ji.jira_verified_at is null or ji.jira_verified_at < ${ts(o.staleBefore)}
           or (ji.jira_missing_since is not null and ji.jira_verified_at < ${ts(o.recheckMissingBefore)}))`;
  return Number(r.n);
}

export type ApplyResult = {
  /** were confirmed deleted, now seen again in Jira */
  restored: string[];
  /** missing for the first time: recorded, not deleted */
  firstSighting: string[];
  /** missing again but not yet long enough since the first sighting */
  waiting: string[];
  /** confirmed deleted by this call */
  confirmedDeleted: string[];
  /** would have been confirmed but the per-run cap was reached; left as "missing once" */
  capped: string[];
  /** keys flagged as moved by this call (newly, or to a different new key) */
  moved: string[];
};

export type ApplyOptions = {
  now: Date;
  confirmAfterMs: number;
  maxNewDeleted: number;
  alreadyConfirmedThisRun: number;
  dryRun: boolean;
  /** false (the default everywhere): never set jira_deleted_at; a repeatedly-missing issue stays a candidate (jira_missing_since) */
  autoConfirm?: boolean;
  /** issue key -> the key Jira now knows it by. Flagged moved: jira_moved_to_key set, jira_deleted_at set (if not already). */
  moved?: Map<string, string>;
};

/** Persist Jira's answers for one batch. `exists` / `missing` keys only; unverifiable keys must not be passed (they change nothing). */
export async function applyVerdicts(existsKeys: string[], missingKeys: string[], o: ApplyOptions): Promise<ApplyResult> {
  const out: ApplyResult = { restored: [], firstSighting: [], waiting: [], confirmedDeleted: [], capped: [], moved: [] };

  if (existsKeys.length > 0) {
    const wasDeleted = await syncDb().$queryRaw<{ issue_key: string }[]>`
      select issue_key from jira_issues where issue_key = any(${existsKeys}::text[]) and (jira_deleted_at is not null or jira_moved_to_key is not null)`;
    out.restored = wasDeleted.map((r) => r.issue_key);
    if (!o.dryRun) {
      await syncDb().$executeRaw`
        update jira_issues set jira_verified_at = ${ts(o.now)}, jira_missing_since = null, jira_deleted_at = null, jira_moved_to_key = null
        where issue_key = any(${existsKeys}::text[])`;
    }
  }

  if (o.moved && o.moved.size > 0) {
    const keys = [...o.moved.keys()];
    const prev = await syncDb().$queryRaw<{ issue_key: string; jira_moved_to_key: string | null }[]>`
      select issue_key, jira_moved_to_key from jira_issues where issue_key = any(${keys}::text[])`;
    const before = new Map(prev.map((r) => [r.issue_key, r.jira_moved_to_key]));
    // Only rows that exist here, and only those whose moved-to key actually changes, are reported; the rest are just re-verified.
    for (const [key, to] of o.moved) if (before.has(key) && before.get(key) !== to) out.moved.push(key);
    if (!o.dryRun) {
      for (const [key, to] of o.moved) {
        if (!before.has(key)) continue;
        await syncDb().$executeRaw`
          update jira_issues set jira_moved_to_key = ${to}, jira_deleted_at = coalesce(jira_deleted_at, ${ts(o.now)}), jira_verified_at = ${ts(o.now)}, jira_missing_since = null
          where issue_key = ${key}`;
      }
    }
  }

  if (missingKeys.length > 0) {
    const rows = await syncDb().$queryRaw<{ issue_key: string; jira_missing_since: Date | null; jira_deleted_at: Date | null }[]>`
      select issue_key, jira_missing_since, jira_deleted_at from jira_issues where issue_key = any(${missingKeys}::text[])`;
    const verifyOnly: string[] = [];
    const strike: string[] = [];
    const confirm: string[] = [];
    let confirmedSoFar = o.alreadyConfirmedThisRun;
    for (const r of rows) {
      if (r.jira_deleted_at) verifyOnly.push(r.issue_key); // already deleted, and still gone
      else if (!r.jira_missing_since) {
        strike.push(r.issue_key);
        out.firstSighting.push(r.issue_key);
      } else if (o.autoConfirm === true && o.now.getTime() - r.jira_missing_since.getTime() >= o.confirmAfterMs) {
        if (confirmedSoFar < o.maxNewDeleted) {
          confirm.push(r.issue_key);
          out.confirmedDeleted.push(r.issue_key);
          confirmedSoFar++;
        } else {
          out.capped.push(r.issue_key);
        }
      } else {
        verifyOnly.push(r.issue_key);
        out.waiting.push(r.issue_key);
      }
    }
    if (!o.dryRun) {
      if (verifyOnly.length)
        await syncDb().$executeRaw`update jira_issues set jira_verified_at = ${ts(o.now)} where issue_key = any(${verifyOnly}::text[])`;
      if (strike.length)
        await syncDb().$executeRaw`update jira_issues set jira_verified_at = ${ts(o.now)}, jira_missing_since = ${ts(o.now)} where issue_key = any(${strike}::text[])`;
      if (confirm.length)
        await syncDb().$executeRaw`update jira_issues set jira_verified_at = ${ts(o.now)}, jira_deleted_at = ${ts(o.now)} where issue_key = any(${confirm}::text[])`;
    }
  }
  return out;
}

/** Audit action written when a sync, not a person, restores an issue that was marked deleted. */
export const ACTION_SYNC_RESTORE = "performance.deleted_issue.restored_by_sync";

/**
 * A sync (or any other read) just received these issues FROM Jira, which is positive evidence they exist: restore any that were
 * flagged deleted and clear a pending "missing once". Touches only rows that carry a flag, so on the normal path it writes nothing.
 * Restores of issues that had been marked deleted are recorded in the audit log (no actor: it was the sync).
 * The reverse is deliberately impossible: absence from a sync response never reaches this module.
 */
export async function markSeenInJira(keys: string[], now: Date = new Date()): Promise<number> {
  let cleared = 0;
  const restored: string[] = [];
  const CHUNK = 400;
  for (let at = 0; at < keys.length; at += CHUNK) {
    const chunk = keys.slice(at, at + CHUNK);
    const rows = await syncDb().$queryRaw<{ issue_key: string; was_deleted: boolean }[]>`
      with prev as (
        select issue_key, jira_deleted_at is not null as was_deleted from jira_issues
        where issue_key = any(${chunk}::text[]) and (jira_deleted_at is not null or jira_missing_since is not null or jira_moved_to_key is not null) for update
      )
      update jira_issues j set jira_deleted_at = null, jira_missing_since = null, jira_moved_to_key = null, jira_verified_at = ${ts(now)}
      from prev where j.issue_key = prev.issue_key
      returning j.issue_key, prev.was_deleted`;
    cleared += rows.length;
    for (const r of rows) if (r.was_deleted) restored.push(r.issue_key);
  }
  if (restored.length > 0) {
    await syncDb().auditLog.create({
      data: {
        userId: null, action: ACTION_SYNC_RESTORE, category: "general", resourceType: "jira_issue", resourceId: restored.length === 1 ? restored[0] : null,
        details: JSON.stringify({ issueKeys: restored.slice(0, 200), count: restored.length, reason: "Jira returned the issue in a sync" }),
        beforeState: JSON.stringify({ jira_deleted_at: "set" }), afterState: JSON.stringify({ jira_deleted_at: null }),
      },
    });
  }
  return cleared;
}

/**
 * How many of these issues would be FIRST sightings: not already a candidate (jira_missing_since) and not deleted. This is what the
 * run-level breaker watches. Re-checks of existing candidates are deliberately not counted: with manual confirmation the review
 * backlog legitimately grows, and a growing backlog must never halt the job.
 */
export async function countFirstSightings(keys: string[]): Promise<number> {
  return (await firstSightingKeys(keys)).size;
}

/** The keys among `keys` that would be a FIRST sighting: not flagged deleted and never recorded as missing before. */
export async function firstSightingKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await syncDb().$queryRaw<{ issue_key: string }[]>`
    select issue_key from jira_issues where issue_key = any(${keys}::text[]) and jira_deleted_at is null and jira_missing_since is null`;
  return new Set(rows.map((r) => r.issue_key));
}

/**
 * A lease so two reconcile runs cannot overlap (an overlapping cron call, a manual trigger, a slow previous tick). Stored in the
 * settings table and taken with ONE atomic statement: insert, or take over only if the previous lease has expired. A crashed holder
 * therefore blocks nothing for longer than the lease. Returns false when someone else holds a live lease.
 */
export async function acquireLease(key: string, ttlMs: number): Promise<boolean> {
  const value = JSON.stringify({ until: new Date(Date.now() + ttlMs).toISOString() });
  const rows = await syncDb().$queryRaw<{ key: string }[]>`
    insert into settings (key, value, updated_at) values (${key}, ${value}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
      where (settings.value::json->>'until')::timestamptz < now()
    returning key`;
  return rows.length > 0;
}

export async function releaseLease(key: string): Promise<void> {
  await syncDb().$executeRaw`delete from settings where key = ${key}`;
}
