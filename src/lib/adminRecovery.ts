import { createHash, randomBytes } from "node:crypto";
import { hashPassword } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { normalizeEmail } from "@/lib/accountId";
import { recordSecurityEvent } from "@/lib/audit/security";
import { throttleKeyHash } from "@/lib/authThrottle";

/**
 * Break-glass: put a new temporary password on an administrator's account, from the host. This is the only route for a sole
 * administrator who has lost every way in, and it has NO network surface: it is a command run on the machine, by someone
 * who already has the database credentials (scripts/performance/reset-admin-password.ts).
 *
 * What it does not do: it does not reactivate a deactivated, pending, rejected or deleted account (recovery must not become a
 * way around account authorization), it does not touch any role, permission or scope, it does not enable any sign-in method,
 * and it does not bypass anything at sign-in: the person still has to sign in with the temporary password, through the
 * normal credential check, rate limits and session creation, and is then forced to choose their own password.
 *
 * What it does: sets the password; sets mustChangePassword; bumps sessionVersion and revokes every session of the account
 * (anyone holding an old cookie is out); clears that account's sign-in failure counter (so a lockout does not stand in the
 * way); and writes one security audit event naming the operating-system user who ran it. The password is returned to the
 * caller once and is never logged or stored in the audit row.
 */

export class RecoveryError extends Error {
  constructor(readonly code: "not_found" | "not_admin" | "not_active", message: string) {
    super(message);
    this.name = "RecoveryError";
  }
}

export type RecoveryOperator = { osUser: string; host: string };

/** What the audit event records as the outcome of an attempt. Every attempt is audited, not only the ones that change something. */
export type RecoveryOutcome = "completed" | "refused_not_found" | "refused_not_admin" | "refused_not_active" | "aborted_by_operator";

const hash12 = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 12);

/** The temporary password: 18 bytes (144 bits) from the operating system's CSPRNG, as base64url. `source` exists so a test can prove it. */
export const TEMPORARY_PASSWORD_BYTES = 18;
export function generateTemporaryPassword(source: (size: number) => Buffer = randomBytes): string {
  return source(TEMPORARY_PASSWORD_BYTES).toString("base64url");
}

/** Audit one recovery attempt that did NOT change anything (a successful reset is audited inside its own transaction). */
export async function recordRecoveryAttempt(outcome: Exclude<RecoveryOutcome, "completed">, emailInput: string, operator: RecoveryOperator, targetUserId: number | null = null): Promise<void> {
  const email = normalizeEmail(emailInput);
  await recordSecurityEvent({
    actorId: null,
    action: "auth.admin_recovery_cli",
    resourceType: "user",
    resourceId: targetUserId,
    details: { outcome, operatingSystemUser: operator.osUser.slice(0, 64), host: operator.host.slice(0, 128), ...(targetUserId ? { targetUserId } : { attempted: hash12(email) }) },
  });
}

/** What would happen, without changing anything (the command's dry run). */
export async function inspectRecoveryTarget(emailInput: string) {
  const email = normalizeEmail(emailInput);
  const user = await prisma.user.findFirst({ where: { email } });
  if (!user) throw new RecoveryError("not_found", `No account with the email ${email || "(empty)"}.`);
  if (user.role !== "admin") throw new RecoveryError("not_admin", `${email} is not an administrator. This command only recovers administrator accounts.`);
  if (user.deletedAt !== null || !user.isActive || user.status !== "active") {
    throw new RecoveryError("not_active", `${email} is deactivated, pending, rejected or deleted. Recovery will not reactivate an account; re-enable it from the user screen first.`);
  }
  return user;
}

export async function resetAdminPassword(
  emailInput: string,
  operator: RecoveryOperator,
  source: (size: number) => Buffer = randomBytes
): Promise<{ userId: number; email: string; temporaryPassword: string }> {
  const target = await inspectRecoveryTarget(emailInput).catch(async (error) => {
    if (error instanceof RecoveryError) await recordRecoveryAttempt(`refused_${error.code}`, emailInput, operator).catch(() => {});
    throw error;
  });
  const temporaryPassword = generateTemporaryPassword(source);
  const passwordHash = await hashPassword(temporaryPassword);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction: the account must still be an active admin at the moment of the change.
    const fresh = await tx.user.findFirst({ where: { id: target.id, role: "admin", isActive: true, deletedAt: null, status: "active" } });
    if (!fresh) throw new RecoveryError("not_active", "The account changed while the recovery was running. Nothing was changed.");
    await tx.user.update({ where: { id: target.id }, data: { passwordHash, mustChangePassword: true, sessionVersion: { increment: 1 } } });
    await tx.userSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: now } });
    await tx.authThrottle.deleteMany({ where: { keyHash: throttleKeyHash("login:email", target.email) } });
    await recordSecurityEvent(
      {
        actorId: null, // nobody is signed in: this is an operator at the host
        action: "auth.admin_recovery_cli",
        resourceType: "user",
        resourceId: target.id,
        details: { targetUserId: target.id, operatingSystemUser: operator.osUser.slice(0, 64), host: operator.host.slice(0, 128), outcome: "completed" satisfies RecoveryOutcome },
      },
      tx
    );
  });
  return { userId: target.id, email: target.email, temporaryPassword };
}
