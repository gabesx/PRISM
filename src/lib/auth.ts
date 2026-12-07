import { cache } from "react";
import { applyRoleBase, type SessionUser } from "@/lib/roles/session";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import { createSessionRow, ensureLegacyCutoff, evaluateLegacy, evaluateSession, loadSession, readSessionPolicy, touchSession } from "@/lib/sessions";
import { AuthInfrastructureError, logAuthInfra } from "@/lib/authLog";

export {
  canManagePersonLeave,
  hasPermission,
  permissionsFor,
} from "@/lib/permissions";

const SESSION_COOKIE = "session";

function secretKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return new TextEncoder().encode(secret);
}

// PRD §2.2 — role string returned in API envelopes
export function resolveApiRole(user: Pick<User, "role">): "ADMIN" | "SUPERVISOR" | "MANAGER" {
  if (user.role === "admin") return "ADMIN";
  if (user.role === "supervisor") return "SUPERVISOR";
  return "MANAGER";
}

/** False for an account with no password (SSO-only or pending): it can never sign in, or reauthenticate, by password. */
export async function verifyPassword(plain: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

/**
 * A bcrypt hash (cost 10, the same as hashPassword) of a random value that was thrown away: nobody knows a password that
 * matches it. It exists only so that sign-in does one real bcrypt comparison whether or not there is a real hash to check,
 * which keeps the response time of "no such account" and "account cannot use a password" the same as "wrong password".
 */
export const DUMMY_PASSWORD_HASH = "$2b$10$ZgA6KGYEpubhtufAOdk8hOTWxtGmlJRTZ87KXQmzgoX3Pjdm5.kjm";

/**
 * Sign-in's password check: ALWAYS performs one bcrypt comparison (against the dummy when there is no usable hash) and only
 * ever returns true for a real hash that matches. Use this where the caller must not reveal why a sign-in failed.
 */
export async function verifyPasswordUniform(plain: string, hash: string | null | undefined): Promise<boolean> {
  const matched = await bcrypt.compare(plain, hash || DUMMY_PASSWORD_HASH);
  return Boolean(hash) && matched;
}

export function hasPassword(user: Pick<User, "passwordHash">): boolean {
  return Boolean(user.passwordHash);
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

/**
 * Mint a session: a row in user_sessions and a cookie whose JWT carries that row's id as `jti`.
 *
 * `sessionVersion` is stamped into the token and re-checked on every read, so bumping the user's stored version (on password
 * change or admin reset) invalidates every cookie issued before it. The row adds what a token alone cannot: idle expiry,
 * per-session revocation and recent-authentication, all enforced server-side (see sessions.ts). The token's own expiry is set
 * to the absolute lifetime in force when it is issued (7 days unless an admin changed it), so it still caps the session.
 */
export async function createSession(
  userId: number,
  sessionVersion = 0,
  mustChangePassword = false,
  method: "password" | "google" = "password"
): Promise<{ jti: string }> {
  // Fail closed: no cookie is issued unless its session row is safely stored first. If the policy cannot be read or the row
  // cannot be written, the sign-in fails with an infrastructure error; it never falls back to a token with no row behind it.
  let policy;
  let jti;
  try {
    policy = await readSessionPolicy();
    jti = await createSessionRow(userId, method);
  } catch (error) {
    logAuthInfra("session_create", error);
    throw new AuthInfrastructureError("session_create", { cause: error });
  }
  const ttlSeconds = policy.absoluteMinutes * 60;
  const token = await new SignJWT({ sub: String(userId), sv: sessionVersion, mcp: mustChangePassword })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secretKey());

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: ttlSeconds,
    path: "/",
  });
  return { jti };
}

/** The current cookie's session id (null when signed out or on a pre-session cookie), for logout and revocation. */
export async function getSessionId(): Promise<string | null> {
  return (await getSessionClaims())?.jti ?? null;
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

/**
 * Verified session claims, or null when there is no valid cookie.
 *
 * Memoized per request (React `cache`): one navigation asks for the session in
 * the layout, in the page, and again in every API route it fans out to, and
 * each ask re-ran the JWT verify. Outside a request scope — tests, the sync
 * scheduler, scripts — `cache` is a pass-through, so nothing is shared between
 * requests.
 */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const getSessionClaims = cache(async (): Promise<{
  userId: number;
  sessionVersion: number;
  /** The session row's id; null for a cookie issued before server-side sessions existed (bounded transition). */
  jti: string | null;
  issuedAt: Date | null;
} | null> => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const id = Number(payload.sub);
    if (!Number.isInteger(id)) return null;
    // Tokens minted before session versioning carry no `sv`; treat them as
    // version 0, which is also the column default, so existing sessions
    // survive the rollout rather than logging everyone out at deploy.
    const sv = payload.sv;
    // A jti that is not a UUID was not minted by createSession: refuse it rather than hand it to the database.
    if (payload.jti !== undefined && (typeof payload.jti !== "string" || !SESSION_ID.test(payload.jti))) return null;
    return {
      userId: id,
      sessionVersion: typeof sv === "number" ? sv : 0,
      jti: payload.jti ?? null,
      issuedAt: typeof payload.iat === "number" ? new Date(payload.iat * 1000) : null,
    };
  } catch {
    return null;
  }
});

export async function getSessionUserId(): Promise<number | null> {
  return (await getSessionClaims())?.userId ?? null;
}

/**
 * The signed-in user, or null.
 *
 * Memoized per request for the same reason as `getSessionClaims` — and here it
 * also saves a database round-trip. The authenticated shell alone asks twice
 * (layout + page) before the page's own queries run, and every API route the
 * client then calls asks again; each of those was a separate `user.findFirst`
 * checked out of a connection pool that background syncs also draw from.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const claims = await getSessionClaims();
  if (claims == null) return null;
  // Three independent lookups, issued together: the session row adds no round trip of its own. If any of them fails the
  // request is NOT authenticated and NOT treated as "signed out" either (that would bounce a signed-in user to the login page
  // on every database hiccup): it fails as an infrastructure error. A valid signature alone is never enough to authorise.
  let user, session, policy;
  try {
    [user, session, policy] = await Promise.all([
      prisma.user.findFirst({ where: { id: claims.userId, isActive: true, deletedAt: null } }),
      claims.jti ? loadSession(claims.jti) : Promise.resolve(null),
      readSessionPolicy(),
    ]);
  } catch (error) {
    logAuthInfra("session_verify", error);
    throw new AuthInfrastructureError("session_verify", { cause: error });
  }
  if (!user) return null;
  // Pending/rejected accounts (registration flow) never hold a protected session, even with a validly signed cookie.
  if (user.status !== "active") return null;
  // Password rotated since this cookie was minted — treat it as signed out.
  if (user.sessionVersion !== claims.sessionVersion) return null;

  const now = new Date();
  if (claims.jti) {
    // The row is the authority: missing (purged or never existed), revoked, past its absolute lifetime, or idle too long.
    if (!session || !evaluateSession(session, user.id, now, policy).ok) return null;
    // Activity bookkeeping, at most one write a minute. The session itself was verified above, so a failed write is logged
    // and the request proceeds: the worst outcome is an idle clock that lags, which can only expire a session early.
    await touchSession(session, now).catch((error) => logAuthInfra("session_touch", error));
  } else {
    // A pre-session cookie: bounded by its own expiry (already enforced), the transition cutoff and the absolute lifetime.
    // The cutoff is created on first need if the deployment has not recorded it yet (see ensureLegacyCutoff). If it cannot be
    // established or verified (unreadable, unwritable, malformed) the legacy cookie is DENIED: the signed-out user simply signs
    // in again and gets a session with a row. An unverifiable cutoff is never treated as "no cutoff".
    const legacyUntil = policy.legacyUntil ?? (await ensureLegacyCutoff(now));
    if (!legacyUntil || !evaluateLegacy(claims.issuedAt, now, { ...policy, legacyUntil }).ok) return null;
  }
  // A custom role is carried as its base role so every capability check below treats it like that role (see lib/roles/session.ts).
  return applyRoleBase(user);
});

/** Require a logged-in user holding `permission`; returns null if not satisfied. */
export async function requirePermission(permission: string): Promise<User | null> {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, permission)) return null;
  return user;
}
