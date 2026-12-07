import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { findIdentityBySubject, findIdentityForUser } from "@/lib/identities";
import type { VerifiedGoogleIdentity } from "@/lib/oidc/protocol";

/**
 * What a verified Google identity may do at the sign-in page. Decided by the DURABLE key (provider + `sub`), never by email:
 *
 *  - a linked identity whose account can sign in            → a session ("session")
 *  - no identity, but an active account holds that address   → the visitor must ALSO prove that account's password ("link")
 *  - a pending or rejected self-registered account          → "awaiting_approval" / "rejected": no session
 *  - no identity and no account                              → "unregistered": the registration policy decides
 *  - anything else                                           → refused. No role is assigned here.
 *
 * The outside only ever sees "could not sign in". `reason` is for the audit log.
 */

export type DenyReason =
  | "identity_user_unavailable" // linked, but the account is disabled, pending, rejected or deleted
  | "no_matching_account" // no identity and no account at that address
  | "account_unavailable" // an account holds the address but cannot sign in
  | "account_has_other_identity" // that account is already linked to a different Google account
  | "registration_domain_not_allowed" // approval mode, but the address or its hosted domain is not on the allow-list
  | "registration_identity_conflict" // approval mode, but this Google account or address is already tied to another account
  | "account_has_no_password"; // nothing to prove ownership with; an administrator-assisted link is a later phase

export type Resolution =
  | { kind: "session"; user: User; identityId: number }
  | { kind: "link"; user: User }
  /** The account exists and is waiting for (pending) or was refused (rejected) an administrator's decision. No session either way. */
  | { kind: "awaiting_approval"; userId: number }
  | { kind: "rejected"; userId: number }
  /** No identity and no account: the registration policy decides (see lib/registration.ts). */
  | { kind: "unregistered" }
  | { kind: "denied"; reason: DenyReason; userId: number | null };

export const canSignIn = (u: Pick<User, "isActive" | "deletedAt" | "status">) => u.isActive && u.deletedAt === null && u.status === "active";

/** A self-registered account that has not been (or will not be) let in. Disabled or deleted accounts are NOT this: they stay plain denials. */
const registrationState = (u: Pick<User, "isActive" | "deletedAt" | "status">): "awaiting_approval" | "rejected" | null =>
  !u.isActive || u.deletedAt !== null ? null : u.status === "pending" ? "awaiting_approval" : u.status === "rejected" ? "rejected" : null;

export async function resolveGoogleSignIn(identity: VerifiedGoogleIdentity): Promise<Resolution> {
  const linked = await findIdentityBySubject("google", identity.subject);
  if (linked) {
    const user = await prisma.user.findUnique({ where: { id: linked.userId } });
    const waiting = user ? registrationState(user) : null;
    if (user && waiting === "awaiting_approval") return { kind: "awaiting_approval", userId: user.id };
    if (user && waiting === "rejected") return { kind: "rejected", userId: user.id };
    if (!user || !canSignIn(user)) return { kind: "denied", reason: "identity_user_unavailable", userId: user?.id ?? null };
    return { kind: "session", user, identityId: linked.id };
  }

  const user = await prisma.user.findFirst({ where: { email: identity.email } });
  if (!user) return { kind: "unregistered" };
  const waiting = registrationState(user);
  if (waiting === "awaiting_approval") return { kind: "awaiting_approval", userId: user.id };
  if (waiting === "rejected") return { kind: "rejected", userId: user.id };
  if (!canSignIn(user)) return { kind: "denied", reason: "account_unavailable", userId: user.id };
  if (await findIdentityForUser(user.id, "google")) return { kind: "denied", reason: "account_has_other_identity", userId: user.id };
  if (!user.passwordHash) return { kind: "denied", reason: "account_has_no_password", userId: user.id };
  return { kind: "link", user };
}

/** An administrator invited this address: an account that can sign in holds it. Used to let it past the allowed-domain restriction. */
export async function hasInvitedAccount(email: string): Promise<boolean> {
  const user = await prisma.user.findFirst({ where: { email } });
  return user !== null && canSignIn(user);
}
