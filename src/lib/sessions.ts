import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { getAllSettings, invalidateSettingsSnapshot } from "@/lib/settings";
import { logAuthInfra } from "@/lib/authLog";
import { parseIsoUtc } from "@/lib/isoTime";
import { validateAuthConfigValue } from "@/lib/config/authConfig";

/**
 * Server-side session state. The session cookie is a signed JWT whose `jti` is the id of a row here; the row, not the
 * token, decides whether the session is still good:
 *
 *  - revoked_at set                       -> revoked (logout, admin action)
 *  - created_at + absolute lifetime past  -> expired, whatever the token says
 *  - last_seen_at + idle timeout past     -> expired from inactivity (idle 0 = no idle limit, today's behaviour)
 *
 * Limits are read from settings on every request and judged against the stored timestamps, so changing a limit applies to
 * existing sessions at their next request: shortening takes effect at once, lengthening only helps sessions that have not
 * already expired (the token's own expiry, fixed when it was issued, still caps it). `last_seen_at` is the activity clock:
 * written at most once a minute per session, by getCurrentUser, so an idle session is detected without a write per request.
 *
 * Cookies issued before this existed carry no `jti`. They are accepted for a bounded transition only (see evaluateLegacy).
 */

export const TOUCH_INTERVAL_MS = 60_000;
const MINUTE = 60_000;

export type SessionPolicy = { idleMinutes: number; absoluteMinutes: number; legacyUntil: Date | null };

export async function readSessionPolicy(): Promise<SessionPolicy> {
  const all = await getAllSettings();
  const num = (key: "session.idle_minutes" | "session.absolute_minutes", fallback: number) => {
    const v = all[key] === undefined ? undefined : validateAuthConfigValue(key, all[key]);
    return v?.ok ? (v.value as number) : fallback;
  };
  const legacy = all["session.legacy_until"] === undefined ? undefined : validateAuthConfigValue("session.legacy_until", all["session.legacy_until"]);
  return {
    idleMinutes: num("session.idle_minutes", 0),
    absoluteMinutes: num("session.absolute_minutes", 10080),
    legacyUntil: legacy?.ok ? parseIsoUtc(legacy.value) : null,
  };
}

export type SessionRow = { id: string; userId: number; createdAt: Date; lastSeenAt: Date; reauthAt: Date | null; revokedAt: Date | null; authMethod: string };
export type SessionVerdict = { ok: true } | { ok: false; reason: "revoked" | "absolute" | "idle" | "mismatch" };

/** Is this session row still good at `now`, under `policy`? */
export function evaluateSession(row: SessionRow, userId: number, now: Date, policy: SessionPolicy): SessionVerdict {
  if (row.userId !== userId) return { ok: false, reason: "mismatch" }; // a token minted for one user can never ride another's row
  if (row.revokedAt) return { ok: false, reason: "revoked" };
  if (now.getTime() >= row.createdAt.getTime() + policy.absoluteMinutes * MINUTE) return { ok: false, reason: "absolute" };
  if (policy.idleMinutes > 0 && now.getTime() >= row.lastSeenAt.getTime() + policy.idleMinutes * MINUTE) return { ok: false, reason: "idle" };
  return { ok: true };
}

export type LegacyVerdict = { ok: true } | { ok: false; reason: "cutoff" | "absolute" };

/**
 * The transition rule for cookies without a session id. They keep their original expiry (the JWT `exp`, already enforced
 * by the signature check), and additionally: not past `legacy_until` (set once by the migration, seven days after deploy),
 * and not older than the absolute lifetime, counted from when the cookie was issued. No row exists for them, so there is no
 * idle limit, no per-session revocation and no recent-authentication; `sessionVersion` revocation, account status and
 * every other check still apply. Reaching the app after the migration is NOT treated as activity.
 */
export function evaluateLegacy(issuedAt: Date | null, now: Date, policy: SessionPolicy): LegacyVerdict {
  if (policy.legacyUntil && now.getTime() >= policy.legacyUntil.getTime()) return { ok: false, reason: "cutoff" };
  // A cutoff can never legitimately be further away than the transition itself (it is "when the build first ran + 7 days", and
  // time only moves forward). A value beyond that is corrupt or tampered with: refuse rather than honour an unbounded window.
  if (policy.legacyUntil && policy.legacyUntil.getTime() > now.getTime() + LEGACY_TRANSITION_MS + MINUTE * 60 * 24) return { ok: false, reason: "cutoff" };
  if (issuedAt && now.getTime() >= issuedAt.getTime() + policy.absoluteMinutes * MINUTE) return { ok: false, reason: "absolute" };
  return { ok: true };
}

/** How long cookies issued before server-side sessions keep working after the new build first runs: the longest they could have lived anyway. */
export const LEGACY_TRANSITION_MS = 7 * 24 * 60 * MINUTE;

/**
 * The end of the transition for cookies without a session id, ANCHORED TO WHEN THE NEW BUILD FIRST RAN, not to when the
 * migration ran (a migration can run days before the code that enforces it). It is recorded once, by a single atomic
 * INSERT ... ON CONFLICT DO NOTHING: concurrent first callers cannot disagree, and nothing ever moves it afterwards (a
 * restart, a redeploy or a rollback and re-deploy all find it already there). Called when the server starts
 * (instrumentation.ts) and, if that did not happen or failed, on the first legacy cookie it meets.
 *
 * It can only SHORTEN a legacy cookie's life: the token's own expiry is enforced by the signature check and is never extended.
 *
 * If it cannot be recorded or verified (the database refuses the write or the read, or the stored value is malformed) this
 * returns null and logs `[auth:infra] stage=legacy_cutoff`, and the caller DENIES the legacy cookie: an unverifiable cutoff is
 * never treated as "no cutoff". The cost is that those users sign in again; the next request tries to establish it again.
 */
export async function ensureLegacyCutoff(now: Date = new Date()): Promise<Date | null> {
  try {
    const proposed = new Date(now.getTime() + LEGACY_TRANSITION_MS).toISOString();
    const nowIso = now.toISOString();
    const inserted = await prisma.$queryRaw<{ value: string }[]>`
      INSERT INTO settings (key, value, updated_at)
      VALUES ('session.legacy_until', ${JSON.stringify(proposed)}, (${nowIso}::timestamptz AT TIME ZONE 'UTC'))
      ON CONFLICT (key) DO NOTHING
      RETURNING value`;
    invalidateSettingsSnapshot();
    const raw = inserted[0]?.value ?? (await prisma.setting.findUnique({ where: { key: "session.legacy_until" } }))?.value;
    const parsed = raw === undefined ? null : parseIsoUtc(JSON.parse(raw));
    if (!parsed) throw Object.assign(new Error("unreadable cutoff"), { name: "UnreadableLegacyCutoff" });
    return parsed;
  } catch (error) {
    logAuthInfra("legacy_cutoff", error);
    return null;
  }
}

export async function createSessionRow(userId: number, authMethod: "password" | "google", now: Date = new Date()): Promise<string> {
  const id = randomUUID();
  await prisma.userSession.create({ data: { id, userId, createdAt: now, lastSeenAt: now, authMethod } });
  return id;
}

export const loadSession = (id: string): Promise<SessionRow | null> => prisma.userSession.findUnique({ where: { id } });

/**
 * Record activity, at most once per TOUCH_INTERVAL_MS per session. One conditional UPDATE: concurrent requests race
 * harmlessly (the first writes, the rest match nothing), and a revoked session is never "refreshed".
 */
export async function touchSession(row: SessionRow, now: Date = new Date()): Promise<void> {
  if (now.getTime() - row.lastSeenAt.getTime() < TOUCH_INTERVAL_MS) return;
  await prisma.userSession.updateMany({
    where: { id: row.id, revokedAt: null, lastSeenAt: { lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } },
    data: { lastSeenAt: now },
  });
}

export async function revokeSession(id: string, now: Date = new Date()): Promise<void> {
  await prisma.userSession.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } });
}

/** Every live session of a user (password change, admin reset, deactivation); `exceptId` keeps the caller's own. */
export async function revokeUserSessions(userId: number, now: Date = new Date(), exceptId?: string): Promise<number> {
  const { count } = await prisma.userSession.updateMany({
    where: { userId, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
    data: { revokedAt: now },
  });
  return count;
}

/** "Sign out everyone". */
export async function revokeAllSessions(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.userSession.updateMany({ where: { revokedAt: null }, data: { revokedAt: now } });
  return count;
}

const DAY = 24 * 60 * MINUTE;

/**
 * Remove rows that can never be valid again: revoked a day ago, past the absolute lifetime (plus a day), or idle past the
 * limit (plus a day). Bounded storage; a purged session whose cookie is replayed simply has no row and is refused.
 */
export async function purgeSessions(now: Date = new Date(), policy?: SessionPolicy): Promise<number> {
  const p = policy ?? (await readSessionPolicy());
  const or: object[] = [
    { revokedAt: { lt: new Date(now.getTime() - DAY) } },
    { createdAt: { lt: new Date(now.getTime() - p.absoluteMinutes * MINUTE - DAY) } },
  ];
  if (p.idleMinutes > 0) or.push({ lastSeenAt: { lt: new Date(now.getTime() - p.idleMinutes * MINUTE - DAY) } });
  const { count } = await prisma.userSession.deleteMany({ where: { OR: or } });
  return count;
}
