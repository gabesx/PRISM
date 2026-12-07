import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ts } from "./deletionStore";
import { classifyKeys, type JiraProbe } from "./jiraExistence";

// Administrator actions on Jira-deleted issues. Deletion is a human decision: the reconciliation job only DISCOVERS missing issues
// (`jira_missing_since`); an administrator turns a candidate into a deleted issue here, and can restore one.
//
//   Mark as Deleted   candidate (jira_missing_since set, not deleted)  ->  jira_deleted_at = now
//                     preceded by a LIVE Jira check: Jira still has the issue -> refused (and the candidate is cleared);
//                     Jira says it is missing -> proceeds; Jira cannot be reached -> proceeds, and the audit row says so.
//   Restore           deleted  ->  active (jira_deleted_at and jira_missing_since cleared, jira_verified_at = now so it is not
//                     instantly re-flagged; it re-enters the reconciliation queue and may become a candidate again later)
//
// Every change commits in ONE transaction with its audit row (who, when, before/after), so an action cannot succeed without a record.
// Both updates are conditional on the expected current state, so a double click or two administrators racing produce one winner.
// Nothing here touches deleted_at (archived orphans), jira_table_history, or any other column of the issue.

export const ACTION_MARK = "performance.deleted_issue.mark";
export const ACTION_RESTORE = "performance.deleted_issue.restore";
export const ACTION_MARK_BLOCKED = "performance.deleted_issue.mark_blocked";

export type Actor = { id: number };

export type ActionFailure = { ok: false; status: 404 | 409; code: "not_found" | "already_deleted" | "not_a_candidate" | "not_deleted" | "jira_has_issue" | "state_changed"; message: string; cleared?: boolean };
export type MarkSuccess = { ok: true; state: "deleted"; jiraCheck: string; at: string; /** set when the administrator deleted an issue Jira still has: a later sync will restore it */ warning?: string };
export type RestoreSuccess = { ok: true; state: "active"; at: string };

const fail = (status: 404 | 409, code: ActionFailure["code"], message: string, cleared?: boolean): ActionFailure => ({ ok: false, status, code, message, ...(cleared ? { cleared } : {}) });

/**
 * `force` is the administrator's "Delete" on ANY active tracker row (not only a reported-missing candidate). It is still the same SOFT
 * delete (the row moves to Deleted Issues, nothing is removed, Restore undoes it) and is audited with `forced: true`. The live Jira check
 * still runs but does not block: if Jira still has the issue the delete proceeds with a warning, because the next sync that returns the
 * issue will restore it (Jira is the authority on existence).
 */
export async function markIssueDeleted(key: string, actor: Actor, probe: JiraProbe | null, allowedTypes: string[], now: Date = new Date(), opts: { force?: boolean } = {}): Promise<MarkSuccess | ActionFailure> {
  const force = opts.force === true;
  const row = await prisma.jiraIssue.findUnique({ where: { issueKey: key }, select: { deletedAt: true, jiraDeletedAt: true, jiraMissingSince: true, issueType: { select: { name: true } } } });
  if (!row || row.deletedAt || !row.issueType || !allowedTypes.includes(row.issueType.name)) return fail(404, "not_found", "Issue not found.");
  if (row.jiraDeletedAt) return fail(409, "already_deleted", "This issue is already marked as deleted.");
  const firstMissing = row.jiraMissingSince;
  if (!force && !firstMissing) return fail(409, "not_a_candidate", "Only issues Jira has reported missing can be marked as deleted.");

  // Live check, outside the transaction (network). It never blocks on an unreachable Jira, but it always says what it saw.
  let jiraCheck = "unverifiable: Jira is not configured";
  let conclusive = false;
  let warning: string | undefined;
  if (probe) {
    const { verdicts, aborted } = await classifyKeys([key], probe);
    const v = verdicts.get(key);
    if (v?.kind === "exists" && force) {
      jiraCheck = "exists_overridden";
      warning = "Jira still has this issue, so the next sync that returns it will restore it.";
    } else if (v?.kind === "exists") {
      await prisma.$transaction(async (tx) => {
        const cleared = await tx.$executeRaw`
          update jira_issues set jira_missing_since = null, jira_verified_at = ${ts(now)}
          where issue_key = ${key} and jira_deleted_at is null and jira_missing_since is not null`;
        if (cleared > 0) {
          await tx.auditLog.create({
            data: {
              userId: actor.id, action: ACTION_MARK_BLOCKED, category: "general", resourceType: "jira_issue", resourceId: key,
              details: JSON.stringify({ issueKey: key, jiraCheck: "exists", note: "Jira still has this issue; the candidate flag was cleared" }),
              beforeState: JSON.stringify({ jira_missing_since: firstMissing?.toISOString() ?? null }), afterState: JSON.stringify({ jira_missing_since: null }),
            },
          });
        }
      });
      return fail(409, "jira_has_issue", "Jira still has this issue, so it was not marked as deleted. It is no longer listed as potentially deleted.", true);
    } else if (v?.kind === "missing") {
      jiraCheck = "confirmed_missing";
      conclusive = true;
    } else {
      jiraCheck = `unverifiable: ${aborted ?? (v?.kind === "unverifiable" ? v.reason : "no answer")}`.slice(0, 200);
    }
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.$queryRaw<{ issue_key: string }[]>`
      update jira_issues set jira_deleted_at = ${ts(now)}${conclusive ? Prisma.sql`, jira_verified_at = ${ts(now)}` : Prisma.empty}
      where issue_key = ${key} and ${force ? Prisma.sql`true` : Prisma.sql`jira_missing_since is not null`} and jira_deleted_at is null and deleted_at is null
      returning issue_key`;
    if (updated.length === 0) return fail(409, "state_changed", "This issue was changed by someone else; reload and try again.");
    await tx.auditLog.create({
      data: {
        userId: actor.id, action: ACTION_MARK, category: "general", resourceType: "jira_issue", resourceId: key,
        details: JSON.stringify({ issueKey: key, jiraCheck, forced: force, firstMissingAt: firstMissing?.toISOString() ?? null }),
        beforeState: JSON.stringify({ jira_deleted_at: null, jira_missing_since: firstMissing?.toISOString() ?? null }),
        afterState: JSON.stringify({ jira_deleted_at: now.toISOString() }),
      },
    });
    return { ok: true as const, state: "deleted" as const, jiraCheck, at: now.toISOString(), ...(warning ? { warning } : {}) };
  });
}

export async function restoreIssue(key: string, actor: Actor, allowedTypes: string[], now: Date = new Date()): Promise<RestoreSuccess | ActionFailure> {
  const row = await prisma.jiraIssue.findUnique({ where: { issueKey: key }, select: { deletedAt: true, jiraDeletedAt: true, issueType: { select: { name: true } } } });
  if (!row || row.deletedAt || !row.issueType || !allowedTypes.includes(row.issueType.name)) return fail(404, "not_found", "Issue not found.");
  if (!row.jiraDeletedAt) return fail(409, "not_deleted", "This issue is not marked as deleted.");

  return prisma.$transaction(async (tx) => {
    const updated = await tx.$queryRaw<{ issue_key: string }[]>`
      update jira_issues set jira_deleted_at = null, jira_missing_since = null, jira_moved_to_key = null, jira_verified_at = ${ts(now)}
      where issue_key = ${key} and jira_deleted_at is not null and deleted_at is null
      returning issue_key`;
    if (updated.length === 0) return fail(409, "state_changed", "This issue was changed by someone else; reload and try again.");
    await tx.auditLog.create({
      data: {
        userId: actor.id, action: ACTION_RESTORE, category: "general", resourceType: "jira_issue", resourceId: key,
        details: JSON.stringify({ issueKey: key, previouslyDeletedAt: row.jiraDeletedAt!.toISOString() }),
        beforeState: JSON.stringify({ jira_deleted_at: row.jiraDeletedAt!.toISOString() }), afterState: JSON.stringify({ jira_deleted_at: null }),
      },
    });
    return { ok: true as const, state: "active" as const, at: now.toISOString() };
  });
}

/**
 * Who marked each issue deleted, from the audit log (the latest "mark" per issue). An issue that is deleted but has no mark entry was
 * deleted by the job's optional automatic confirmation and shows as "System".
 */
export async function deletionMarkers(keys: string[]): Promise<Map<string, { name: string; at: Date }>> {
  const out = new Map<string, { name: string; at: Date }>();
  if (keys.length === 0) return out;
  const rows = await prisma.$queryRaw<{ resource_id: string; created_at: Date; name: string | null }[]>`
    select distinct on (a.resource_id) a.resource_id, a.created_at, u.name
    from audit_logs a left join users u on u.id = a.user_id
    where a.action = ${ACTION_MARK} and a.resource_id = any(${keys}::text[])
    order by a.resource_id, a.created_at desc`;
  for (const r of rows) out.set(r.resource_id, { name: r.name ?? "Former user", at: r.created_at });
  return out;
}
