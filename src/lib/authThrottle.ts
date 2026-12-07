import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { COUNT_CAP } from "@/lib/throttleModel";

/**
 * Sign-in attempt counters, in the database so they survive restarts and are shared by every instance.
 *
 * Fixed windows, like the in-memory limiter this replaces: the first attempt opens a window, every attempt in it counts
 * (blocked ones too, so hammering does not earn a fresh budget), and the count is judged against a limit. The whole
 * "open a window or count in it" step is ONE statement (INSERT … ON CONFLICT DO UPDATE), so concurrent attempts cannot lose
 * counts or both reset the window. Keys are hashed: the table holds no email addresses or IP addresses. Rows are bounded
 * by the purge below (and by the per-IP budget, which limits how many distinct email keys one address can open).
 */

export { refundStep, throttleStep, COUNT_CAP, type ThrottleState } from "@/lib/throttleModel";

export const throttleKeyHash = (scope: string, subject: string): string => createHash("sha256").update(`${scope}:${subject}`).digest("hex");

/** `windowStart` identifies the window this attempt was counted in, for `refundThrottle`. */
export type ThrottleResult = { allowed: boolean; count: number; retryAfterSeconds: number; windowStart: Date };

export async function hitThrottle(scope: string, subject: string, limit: number, windowSeconds: number, now: Date = new Date()): Promise<ThrottleResult> {
  const keyHash = throttleKeyHash(scope, subject);
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - windowSeconds * 1000).toISOString();
  // Parameter order matters to the test double (lib/../test/harness.ts): key, now, cutoff, cutoff, now.
  // ISO strings with an explicit zone, converted to UTC wall-clock, so the database's own time zone is irrelevant.
  const rows = await prisma.$queryRaw<{ count: number; window_start: Date }[]>`
    INSERT INTO auth_throttle (key_hash, window_start, count)
    VALUES (${keyHash}, (${nowIso}::timestamptz AT TIME ZONE 'UTC'), 1)
    ON CONFLICT (key_hash) DO UPDATE SET
      count = CASE WHEN auth_throttle.window_start <= (${cutoffIso}::timestamptz AT TIME ZONE 'UTC')
                   THEN 1 ELSE LEAST(auth_throttle.count + 1, ${COUNT_CAP}) END,
      window_start = CASE WHEN auth_throttle.window_start <= (${cutoffIso}::timestamptz AT TIME ZONE 'UTC')
                          THEN (${nowIso}::timestamptz AT TIME ZONE 'UTC') ELSE auth_throttle.window_start END
    RETURNING count, window_start`;
  const { count, window_start } = rows[0];
  const resetsAt = new Date(window_start).getTime() + windowSeconds * 1000;
  return { allowed: count <= limit, count, retryAfterSeconds: Math.max(1, Math.ceil((resetsAt - now.getTime()) / 1000)), windowStart: new Date(window_start) };
}

/**
 * A counted attempt turned out to be a success: give back that one attempt (see `refundStep`). This is what lets a shared
 * address (an office) sign many people in without their sign-ins eating the budget meant for guessing, WITHOUT letting a
 * success wipe the failures already counted against the address. Use `clearThrottle` only for state that belongs to one account.
 */
export async function refundThrottle(scope: string, subject: string, windowStart: Date): Promise<void> {
  const keyHash = throttleKeyHash(scope, subject);
  const startIso = windowStart.toISOString();
  // One statement. If the counter is above 1 it is decremented; if it is exactly 1 the row is removed. Both look at the same
  // snapshot, so exactly one of them applies, and a hit racing in between waits on the row lock.
  await prisma.$executeRaw`
    WITH dec AS (
      UPDATE auth_throttle SET count = count - 1
      WHERE key_hash = ${keyHash} AND window_start = (${startIso}::timestamptz AT TIME ZONE 'UTC') AND count > 1
      RETURNING 1
    )
    DELETE FROM auth_throttle
    WHERE key_hash = ${keyHash} AND window_start = (${startIso}::timestamptz AT TIME ZONE 'UTC') AND count = 1`;
}

/** Forget the counters for these subjects (a successful sign-in clears its own budget). */
export async function clearThrottle(scope: string, subjects: string[]): Promise<void> {
  if (subjects.length === 0) return;
  await prisma.authThrottle.deleteMany({ where: { keyHash: { in: subjects.map((s) => throttleKeyHash(scope, s)) } } });
}

/** Longest window an admin may configure is 60 minutes; anything older than two hours can never matter again. */
export const THROTTLE_RETENTION_SECONDS = 2 * 60 * 60;

export async function purgeThrottle(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.authThrottle.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - THROTTLE_RETENTION_SECONDS * 1000) } } });
  return count;
}
