import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { normalizeEmail } from "@/lib/accountId";
import { normalizeIp, UNIDENTIFIED } from "@/lib/clientIp";
import { throttleKeyHash } from "@/lib/authThrottle";
import { recordSecurityEvent } from "@/lib/audit/security";

/**
 * Host-only unlock of a sign-in lockout (scripts/performance/unlock-sign-in.ts), for the legitimate case of someone locked out
 * of their own account, or an office behind one address blocked by someone else's failures. Deliberately narrow:
 *
 *  - ONE subject per run: one account OR one address. There is no "all", no wildcard, no way to clear the table, and no way to
 *    clear the shared "unidentified" budget (that one is shared by every request whose address could not be resolved, so
 *    clearing it would hand the whole population a fresh budget).
 *  - An address is accepted only as a valid IP address and is reduced to the same bucket the counter uses (IPv6 to its /64).
 *  - A reason is required, recorded in the audit event with the operating-system user, the subject (as an id or a short hash,
 *    not as typed text) and the outcome.
 *
 * It is not the routine path to anything else: it clears counters only. It cannot reset a password, reactivate an account or
 * change a limit. The emergency alternative (a manual DELETE, see docs/ops/runbook.md) is for when the database is the problem.
 */

export class UnlockError extends Error {
  constructor(readonly code: "invalid_subject" | "invalid_reason" | "refused_shared_budget", message: string) {
    super(message);
    this.name = "UnlockError";
  }
}

export type UnlockOperator = { osUser: string; host: string };
export type UnlockResult = { subjectType: "account" | "address"; cleared: boolean };

export const MIN_REASON_LENGTH = 10;
const hash12 = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);

function cleanReason(reason: string): string {
  const r = reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  if (r.length < MIN_REASON_LENGTH) throw new UnlockError("invalid_reason", `A reason of at least ${MIN_REASON_LENGTH} characters is required (it is written to the audit log).`);
  return r;
}

export async function unlockAccount(emailInput: string, operator: UnlockOperator, reason: string): Promise<UnlockResult> {
  const email = normalizeEmail(emailInput);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UnlockError("invalid_subject", "That is not an email address.");
  const why = cleanReason(reason);
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true } });
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.authThrottle.deleteMany({ where: { keyHash: throttleKeyHash("login:email", email) } });
    await recordSecurityEvent(
      {
        actorId: null,
        action: "auth.throttle_unlocked",
        resourceType: "account",
        resourceId: user?.id ?? null,
        details: { subjectType: "account", subject: user ? `user:${user.id}` : `unknown:${hash12(email)}`, operatingSystemUser: operator.osUser.slice(0, 64), host: operator.host.slice(0, 128), reason: why, outcome: count > 0 ? "cleared" : "nothing_to_clear" },
      },
      tx
    );
    return { subjectType: "account" as const, cleared: count > 0 };
  });
}

export async function unlockAddress(ipInput: string, operator: UnlockOperator, reason: string): Promise<UnlockResult> {
  if (ipInput.trim().toLowerCase() === UNIDENTIFIED) {
    throw new UnlockError("refused_shared_budget", "The shared 'unidentified' budget cannot be cleared: it belongs to every request whose address could not be resolved. Fix TRUSTED_PROXY_HOPS instead.");
  }
  const bucket = normalizeIp(ipInput);
  if (!bucket) throw new UnlockError("invalid_subject", "That is not a valid IP address.");
  const why = cleanReason(reason);
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.authThrottle.deleteMany({ where: { keyHash: throttleKeyHash("login:ip", bucket) } });
    await recordSecurityEvent(
      {
        actorId: null,
        action: "auth.throttle_unlocked",
        resourceType: "address",
        resourceId: null,
        details: { subjectType: "address", subject: `address:${hash12(bucket)}`, operatingSystemUser: operator.osUser.slice(0, 64), host: operator.host.slice(0, 128), reason: why, outcome: count > 0 ? "cleared" : "nothing_to_clear" },
      },
      tx
    );
    return { subjectType: "address" as const, cleared: count > 0 };
  });
}
