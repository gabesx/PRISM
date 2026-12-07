import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";
import { isGoogleOperational } from "@/lib/oidc/googleConfig";

/**
 * Admin lockout guard. The invariant: after any change, at least one admin account must still have a WORKING WAY IN.
 *
 * A working admin is an account that is role "admin", active, not pending/rejected, not deleted, and can actually sign in
 * by some enabled method: a password (password sign-in enabled AND the account has a password hash), or Google (Google operational,
 * the account has its identity linked, and the linked Google address is at an allowed domain when domains are restricted).
 *
 * It protects the changes that can remove the last way in: demoting, deactivating or deleting an admin, removing an admin's
 * password, and turning a sign-in method off. Callers run it inside the transaction that makes the change, and it takes a
 * database advisory lock first, so two administrators cannot each remove the other's access at the same moment: the second
 * one waits, then sees the state the first left and is refused.
 *
 * A change that does not reduce the number of working admins is never refused, so an installation that already has none
 * (a broken state) is not made unfixable by this guard.
 */

/** pg_advisory_xact_lock key. Arbitrary but fixed; other advisory locks in the app use different keys. */
export const ADMIN_ACCESS_LOCK_KEY = 7_410_001;

export type AdminCandidate = {
  id: number;
  role: string;
  isActive: boolean;
  status: string;
  deletedAt: Date | null;
  hasPassword: boolean;
  /** The account has a Google identity linked. */
  hasGoogleIdentity?: boolean;
  /** Domain of the Google address recorded when the identity was linked (for the allowed-domains check). */
  googleEmailDomain?: string | null;
};

/** A proposed change to one account. Omitted fields are unchanged. */
export type AdminChange = { userId: number; role?: string; isActive?: boolean; deleted?: boolean; removePassword?: boolean; removeIdentity?: boolean; status?: string };

export type AccessState = { passwordEnabled: boolean; googleOperational?: boolean; allowedDomains?: string[] };

/** Does this account have a working way in, given the enabled methods? The single place later steps extend. */
export function hasWorkingMethod(user: AdminCandidate, state: AccessState): boolean {
  if (state.passwordEnabled && user.hasPassword) return true;
  if (!state.googleOperational || !user.hasGoogleIdentity) return false;
  const domains = state.allowedDomains ?? [];
  return domains.length === 0 || (user.googleEmailDomain != null && domains.includes(user.googleEmailDomain));
}

export function isWorkingAdmin(user: AdminCandidate, state: AccessState): boolean {
  return user.role === "admin" && user.isActive && user.status === "active" && user.deletedAt === null && hasWorkingMethod(user, state);
}

export function applyChanges(users: AdminCandidate[], changes: AdminChange[]): AdminCandidate[] {
  return users.map((u) => {
    const c = changes.find((x) => x.userId === u.id);
    if (!c) return u;
    return {
      ...u,
      role: c.role ?? u.role,
      isActive: c.isActive ?? u.isActive,
      status: c.status ?? u.status,
      deletedAt: c.deleted ? new Date(0) : u.deletedAt,
      hasPassword: c.removePassword ? false : u.hasPassword,
      hasGoogleIdentity: c.removeIdentity ? false : u.hasGoogleIdentity,
    };
  });
}

export function countWorkingAdmins(users: AdminCandidate[], state: AccessState): number {
  return users.filter((u) => isWorkingAdmin(u, state)).length;
}

/** Pure decision: would applying `changes` (and `proposedState`) leave the installation without a way in? */
export function wouldLockOut(users: AdminCandidate[], current: AccessState, changes: AdminChange[], proposed?: Partial<AccessState>): { lockedOut: boolean; before: number; after: number } {
  const before = countWorkingAdmins(users, current);
  const after = countWorkingAdmins(applyChanges(users, changes), { ...current, ...proposed });
  return { lockedOut: after < 1 && after < before, before, after };
}

export class AdminLockoutError extends Error {
  constructor() {
    super("At least one active admin must remain.");
    this.name = "AdminLockoutError";
  }
}

/**
 * Take the lock, read the admins (and anyone being promoted), and refuse the change if it would leave no working admin.
 * `tx` must be the transaction that goes on to make the change.
 */
export async function assertAdminAccessPath(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "user" | "userIdentity">,
  changes: AdminChange[],
  proposed?: { passwordEnabled?: boolean; googleEnabled?: boolean; allowedDomains?: string[] },
  preloaded?: AccessContext
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_ACCESS_LOCK_KEY})`;
  const ids = changes.map((c) => c.userId);
  const rows = await tx.user.findMany({
    where: { OR: [{ role: "admin" }, ...(ids.length ? [{ id: { in: ids } }] : [])] },
    select: { id: true, role: true, isActive: true, status: true, deletedAt: true, passwordHash: true },
  });
  const identities = await tx.userIdentity.findMany({ where: { userId: { in: rows.map((r) => r.id) }, provider: "google" }, select: { userId: true, emailAtLink: true } });
  const byUser = new Map(identities.map((i) => [i.userId, i.emailAtLink.slice(i.emailAtLink.lastIndexOf("@") + 1).toLowerCase()]));
  const users: AdminCandidate[] = rows.map((r) => ({ id: r.id, role: r.role, isActive: r.isActive, status: r.status, deletedAt: r.deletedAt, hasPassword: Boolean(r.passwordHash), hasGoogleIdentity: byUser.has(r.id), googleEmailDomain: byUser.get(r.id) ?? null }));
  const { cfg, googleOperational } = preloaded ?? (await loadAccessContext());
  const current: AccessState = { passwordEnabled: effectivePasswordEnabled(cfg), googleOperational, allowedDomains: cfg["auth.allowed_domains"] };
  const next: Partial<AccessState> = {};
  if (proposed?.passwordEnabled !== undefined) next.passwordEnabled = effectivePasswordEnabled({ "auth.password_enabled": proposed.passwordEnabled });
  if (proposed?.googleEnabled === false) next.googleOperational = false;
  if (proposed?.allowedDomains !== undefined) next.allowedDomains = proposed.allowedDomains;
  const proposedState = Object.keys(next).length > 0 ? next : undefined;
  if (wouldLockOut(users, current, changes, proposedState).lockedOut) throw new AdminLockoutError();
}

/** The sign-in configuration the guard weighs the change against. */
export type AccessContext = { cfg: Awaited<ReturnType<typeof readAuthConfig>>; googleOperational: boolean };
export async function loadAccessContext(): Promise<AccessContext> {
  const cfg = await readAuthConfig();
  return { cfg, googleOperational: await isGoogleOperational() };
}

/**
 * Run `fn` in a transaction that first checks the lockout invariant for `changes`.
 *
 * The configuration is read BEFORE the transaction opens, not inside it: those reads use the shared connection pool, and a
 * transaction that holds a connection while it waits for a connection can deadlock the pool when many guarded changes arrive at
 * once (every connection held by a transaction waiting for the lock, the lock holder unable to read its settings). Settings were
 * already served from a short-lived snapshot, so this is no staler than before.
 */
export async function withAdminAccessGuard<T>(changes: AdminChange[], fn: (tx: Prisma.TransactionClient) => Promise<T>, proposed?: { passwordEnabled?: boolean; googleEnabled?: boolean; allowedDomains?: string[] }): Promise<T> {
  const context = await loadAccessContext();
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await assertAdminAccessPath(tx, changes, proposed, context);
    return fn(tx);
  });
}
