import type { Prisma, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readAuthConfig } from "@/lib/config/authConfig";
import { recordSecurityEvent } from "@/lib/audit/security";
import { IdentityConflictError, linkIdentity } from "@/lib/identities";
import { canAssignRole, canManageAccount } from "@/lib/roles/delegation";
import { loadRolesFresh } from "@/lib/roles/store";
import type { SessionUser } from "@/lib/roles/session";
import type { VerifiedGoogleIdentity } from "@/lib/oidc/protocol";

/**
 * Self-registration with administrator approval (registration.mode = "approval").
 *
 * There is no second account system: a request IS a users row (status "pending", role "user", no password) plus one
 * registration_requests row holding the request metadata and, later, the decision. `getCurrentUser` already refuses any session
 * for a status other than "active", so a pending or rejected account can hold no authenticated session and reach no protected API.
 *
 * Every state change is ONE conditional UPDATE (`WHERE status = <expected>`), so two administrators deciding the same request, or one
 * visitor signing in twice at once, can never produce two outcomes: the loser sees count 0 and is told it was already decided.
 */

export type RequestStatus = "pending" | "approved" | "rejected";

/** The domain policy for a NEW account. Fails closed: approval mode needs a non-empty allow-list, and the address's domain AND the signed
 *  `hd` claim must each EQUAL a listed domain (exact match on the part after the last "@": never a suffix test). */
export function domainAllowed(email: string, hostedDomain: string | null, allowed: readonly string[], allowedEmails: readonly string[] = []): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  // An address listed by name (Allowed accounts) may request an account even outside every allowed domain; an address AT an allowed domain still needs the `hd` rule below.
  if (allowedEmails.includes(email.toLowerCase()) && !allowed.includes(email.slice(at + 1).toLowerCase())) return email.slice(at + 1).toLowerCase();
  if (!hostedDomain || allowed.length === 0) return null;
  const domain = email.slice(at + 1).toLowerCase();
  const hd = hostedDomain.toLowerCase();
  return domain === hd && allowed.includes(domain) ? domain : null;
}

/** New accounts a single address may create per hour. High enough for an office behind one NAT, low enough to stop a script. */
export const REGISTRATION_IP_LIMIT = 20;

export type RegistrationOutcome =
  | { kind: "pending"; created: boolean }
  | { kind: "rejected" }
  | { kind: "denied"; reason: "registration_closed" | "domain_not_allowed" | "identity_conflict" };

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === "P2002";

/**
 * A verified Google identity with no linked identity and no account at its address, in approval mode. Creates the pending account, links
 * the identity (so the next sign-in resolves by the durable key) and records the request, all in one transaction. Idempotent and safe under
 * concurrency: a second simultaneous call loses on the unique indexes and reports the already-pending state.
 */
export async function requestRegistration(identity: VerifiedGoogleIdentity, now = new Date()): Promise<RegistrationOutcome> {
  const cfg = await readAuthConfig();
  if (cfg["registration.mode"] !== "approval") return { kind: "denied", reason: "registration_closed" };
  const email = identity.email.trim().toLowerCase();
  const domain = domainAllowed(email, identity.hostedDomain, cfg["auth.allowed_domains"], cfg["auth.allowed_emails"]);
  if (!domain) return { kind: "denied", reason: "domain_not_allowed" };
  // The sign-in lookup is an exact match; an existing account whose address differs only in case must not get a second, pending twin.
  const twin = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { status: true } });
  if (twin) return twin.status === "pending" ? { kind: "pending", created: false } : twin.status === "rejected" ? { kind: "rejected" } : { kind: "denied", reason: "identity_conflict" };
  try {
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name: (identity.name?.trim() || email.split("@")[0]).slice(0, 120), email, passwordHash: null, role: "user", status: "pending", isActive: true },
      });
      await linkIdentity(tx, { userId: user.id, provider: "google", subject: identity.subject, email, now });
      await tx.registrationRequest.create({ data: { userId: user.id, email, hostedDomain: domain, status: "pending", requestedAt: now } });
      await recordSecurityEvent({ actorId: null, action: "registration.requested", resourceType: "account", resourceId: user.id, details: { domain } }, tx);
    });
    return { kind: "pending", created: true };
  } catch (error) {
    if (error instanceof IdentityConflictError) return { kind: "denied", reason: "identity_conflict" };
    if (!isUniqueViolation(error)) throw error;
    // Lost a race (same address or same Google account): report whatever the winner left behind.
    const existing = await prisma.user.findFirst({ where: { email } });
    if (existing?.status === "pending") return { kind: "pending", created: false };
    if (existing?.status === "rejected") return { kind: "rejected" };
    return { kind: "denied", reason: "identity_conflict" };
  }
}

export class RegistrationError extends Error {
  constructor(message: string, readonly status: 403 | 404 | 409 | 422) {
    super(message);
    this.name = "RegistrationError";
  }
}

const asSession = (actor: User): SessionUser => actor as SessionUser;

async function loadForDecision(tx: Prisma.TransactionClient, id: number) {
  const request = await tx.registrationRequest.findUnique({ where: { id }, include: { user: true } });
  if (!request) throw new RegistrationError("Request not found.", 404);
  return request;
}

function guardActor(actor: User, request: { userId: number }) {
  if (actor.id === request.userId) throw new RegistrationError("You can't decide your own request.", 403);
}

/** pending -> approved: the account becomes active with the role the approver picked. */
export async function approveRegistration(actor: User, requestId: number, role: string, now = new Date()): Promise<void> {
  if (typeof role !== "string" || role === "") throw new RegistrationError("Choose a role.", 422);
  if (!(await loadRolesFresh()).has(role)) throw new RegistrationError("Unknown role.", 422);
  const verdict = await canAssignRole(asSession(actor), role); // no escalation: only what the approver may already assign
  if (!verdict.ok) throw new RegistrationError(verdict.message, 403);
  await prisma.$transaction(async (tx) => {
    const request = await loadForDecision(tx, requestId);
    guardActor(actor, request);
    const target = await canManageAccount(asSession(actor), { id: request.userId, role });
    if (!target.ok) throw new RegistrationError(target.message, 403);
    const won = await tx.registrationRequest.updateMany({ where: { id: requestId, status: "pending" }, data: { status: "approved", decidedById: actor.id, decidedAt: now, assignedRole: role, rejectReason: null } });
    if (won.count !== 1) throw new RegistrationError("This request was already decided.", 409);
    await tx.user.update({ where: { id: request.userId }, data: { status: "active", role } }); // isActive is left as it is: an administrator who deactivated the account keeps it deactivated
    await recordSecurityEvent({ actorId: actor.id, action: "registration.request_decided", resourceType: "account", resourceId: request.userId, details: { decision: "approved", role, requestId } }, tx);
  });
}

/** pending -> rejected. The account stays, with no way in; the same person cannot simply register again. */
export async function rejectRegistration(actor: User, requestId: number, reason: string | null, now = new Date()): Promise<void> {
  const cleaned = reason?.trim() ? reason.trim().slice(0, 500) : null;
  await prisma.$transaction(async (tx) => {
    const request = await loadForDecision(tx, requestId);
    guardActor(actor, request);
    const won = await tx.registrationRequest.updateMany({ where: { id: requestId, status: "pending" }, data: { status: "rejected", decidedById: actor.id, decidedAt: now, assignedRole: null, rejectReason: cleaned } });
    if (won.count !== 1) throw new RegistrationError("This request was already decided.", 409);
    await tx.user.update({ where: { id: request.userId }, data: { status: "rejected" } });
    await recordSecurityEvent({ actorId: actor.id, action: "registration.request_decided", resourceType: "account", resourceId: request.userId, details: { decision: "rejected", requestId, reason: cleaned } }, tx);
  });
}

/** rejected -> pending: the administrative way to give a rejected person another chance. */
export async function resetRegistration(actor: User, requestId: number, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const request = await loadForDecision(tx, requestId);
    guardActor(actor, request);
    const won = await tx.registrationRequest.updateMany({ where: { id: requestId, status: "rejected" }, data: { status: "pending", requestedAt: now, decidedById: null, decidedAt: null, assignedRole: null, rejectReason: null } });
    if (won.count !== 1) throw new RegistrationError("Only a rejected request can be reset.", 409);
    await tx.user.update({ where: { id: request.userId }, data: { status: "pending" } });
    await recordSecurityEvent({ actorId: actor.id, action: "registration.request_reset", resourceType: "account", resourceId: request.userId, details: { requestId } }, tx);
  });
}

export type RequestView = {
  id: number; userId: number; name: string; email: string; domain: string; status: RequestStatus; requestedAt: string;
  decidedAt: string | null; decidedBy: string | null; assignedRole: string | null; rejectReason: string | null;
};

export async function listRegistrationRequests(filter: RequestStatus | "all"): Promise<{ requests: RequestView[]; counts: Record<RequestStatus, number> }> {
  const [rows, grouped] = await Promise.all([
    prisma.registrationRequest.findMany({ where: filter === "all" ? {} : { status: filter }, include: { user: { select: { name: true } }, decidedBy: { select: { name: true } } }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }], take: 500 }),
    prisma.registrationRequest.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const counts: Record<RequestStatus, number> = { pending: 0, approved: 0, rejected: 0 };
  for (const g of grouped) if (g.status in counts) counts[g.status as RequestStatus] = g._count._all;
  return {
    counts,
    requests: rows.map((r) => ({ id: r.id, userId: r.userId, name: r.user.name, email: r.email, domain: r.hostedDomain, status: r.status as RequestStatus, requestedAt: r.requestedAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null, decidedBy: r.decidedBy?.name ?? null, assignedRole: r.assignedRole, rejectReason: r.rejectReason })),
  };
}

export const pendingRegistrationCount = () => prisma.registrationRequest.count({ where: { status: "pending" } });
