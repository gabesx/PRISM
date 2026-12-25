import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { changedFields, redactValue, redactedJson } from "@/lib/audit/redact";

/**
 * Security audit trail. One table, not two: events go to `audit_logs` with category "security", beside the
 * pre-existing `auth.*` / `users.*` rows, which are recognised by action prefix instead of being rewritten.
 * Page-visit analytics live in `user_activity` and never mix with this.
 *
 * Callers inside a transaction pass the transaction client so the change and its audit row commit together:
 * a security-relevant change must not succeed without leaving a record.
 */

export const SECURITY_ACTIONS = [
  "auth.login_failed",
  "auth.admin_recovery_cli",
  "auth.throttle_unlocked",
  "auth.config_changed",
  "auth.provider_configured",
  "auth.provider_verified",
  "auth.provider_verification_reset",
  "auth.sso_failed",
  "auth.sso_login",
  "auth.reauthenticated",
  "auth.password_set",
  "auth.provider_enabled",
  "auth.provider_disabled",
  "auth.identity_linked",
  "auth.identity_unlinked",
  "auth.recovery_link_issued",
  "auth.recovery_link_used",
  "auth.session_policy_changed",
  "auth.sessions_revoked",
  "registration.policy_changed",
  "registration.invitation_issued",
  "registration.invitation_used",
  "registration.requested",
  "registration.request_decided",
  "registration.request_reset",
  "access.default_role_changed",
  "access.domains_changed",
  "legal.draft_saved",
  "legal.published",
  "legal.withdrawn",
  "legal.enforcement_changed",
  "legal.acknowledged",
  "branding.changed",
  "user.status_changed",
  "user.role_changed",
  "prism.config_changed",
  "prism.installation_changed",
  "prism.repository_onboarded",
  "prism.repository_disabled",
  "prism.repository_removed",
  "prism.grant_added",
  "prism.grant_level_changed",
  "prism.grant_revoked",
  "prism.capability_changed",
  "prism.data_purged",
  "prism.executor_set",
  "prism.executor_cleared",
  "prism.executor_person_created",
  "prism.executor_person_updated",
  "prism.executor_person_deleted",
  "prism.note_created",
  "prism.note_edited",
  "prism.note_deleted",
  "prism.note_resolved",
  "prism.note_reopened",
] as const;
export type SecurityAction = (typeof SECURITY_ACTIONS)[number];

/** Action prefixes of events written before the category column existed; still part of the security history. */
const LEGACY_SECURITY_PREFIXES = ["auth.", "users."] as const;

type Db = Pick<Prisma.TransactionClient, "auditLog">;

export type SecurityEventInput = {
  actorId: number | null;
  action: SecurityAction;
  resourceType: string;
  resourceId?: string | number | null;
  /** Full before/after objects; only the changed fields are stored, redacted. */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  /** Extra safe metadata (ids, counts, reasons). Redacted like everything else. */
  details?: Record<string, unknown>;
};

export async function recordSecurityEvent(event: SecurityEventInput, db: Db = prisma): Promise<void> {
  const diff =
    event.before || event.after ? changedFields(event.before ?? {}, event.after ?? {}) : null;
  await db.auditLog.create({
    data: {
      userId: event.actorId,
      action: event.action,
      category: "security",
      resourceType: event.resourceType.slice(0, 40),
      resourceId: event.resourceId == null ? null : String(event.resourceId).slice(0, 64),
      beforeState: diff && Object.keys(diff.before).length > 0 ? redactedJson(diff.before) : null,
      afterState: diff && Object.keys(diff.after).length > 0 ? redactedJson(diff.after) : null,
      details: redactedJson(event.details),
    },
  });
}

/** Where-clause for the unified security history: new category rows plus the legacy auth. and users. rows. */
export function securityEventWhere(): Prisma.AuditLogWhereInput {
  return {
    OR: [
      { category: "security" },
      ...LEGACY_SECURITY_PREFIXES.map((p) => ({ action: { startsWith: p } })),
    ],
  };
}

export type SecurityEventView = {
  id: number;
  at: string;
  actorId: number | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  before: unknown;
  after: unknown;
  details: unknown;
  legacy: boolean;
};

function parse(json: string | null): unknown {
  if (json == null) return null;
  try {
    return redactValue(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * Read-only unified view. Redaction is applied again on the way out, so a legacy row (or a hand-edited one)
 * written before the redaction rules existed cannot leak through the viewer.
 */
export async function listSecurityEvents(opts: { limit?: number; beforeId?: number } = {}): Promise<SecurityEventView[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await prisma.auditLog.findMany({
    where: { AND: [securityEventWhere(), opts.beforeId ? { id: { lt: opts.beforeId } } : {}] },
    orderBy: { id: "desc" },
    take: limit,
  });
  return rows.map((r) => ({
    id: r.id,
    at: r.createdAt.toISOString(),
    actorId: r.userId,
    action: r.action,
    resourceType: r.resourceType,
    resourceId: r.resourceId,
    before: parse(r.beforeState),
    after: parse(r.afterState),
    details: parse(r.details),
    legacy: r.category !== "security",
  }));
}
