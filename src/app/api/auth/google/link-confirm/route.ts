import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createSession, verifyPasswordUniform } from "@/lib/auth";
import { clearThrottle, hitThrottle, refundThrottle } from "@/lib/authThrottle";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";
import { clientIp } from "@/lib/clientIp";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { IdentityConflictError, linkIdentity } from "@/lib/identities";
import { clearLinkChallengeCookie, consumeLinkChallenge, LINK_CHALLENGE_COOKIE, takeLinkAttempt } from "@/lib/linkChallenges";
import { markReauthenticated } from "@/lib/reauth";
import { isGoogleOperational, ssoKilled } from "@/lib/oidc/googleConfig";
import { canSignIn } from "@/lib/oidc/signIn";

/**
 * The second step of a first-time Google sign-in to an account that has a password: the visitor proves that account's password.
 * Only then is the Google identity attached and a session issued. The email match alone never links anything.
 *
 * Guessing is bounded three ways: the challenge itself allows five tries, then it is spent; the account's own sign-in budget
 * (the same one the login form uses) counts every try; and so does the address's. A wrong password and an expired challenge look
 * the same from outside.
 */
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number, headers: Record<string, string> = {}) => NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
const INVALID = { success: false, message: "That did not work. Check your password, or start again from the sign-in page." };

export async function POST(req: NextRequest) {
  if (ssoKilled()) return json({ success: false, message: "Not found." }, 404);

  let body: { password?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid request." }, 400);
  }
  const password = typeof body.password === "string" ? body.password : "";
  const token = req.cookies.get(LINK_CHALLENGE_COOKIE)?.value ?? "";
  if (password === "" || password.length > 1024) return json(INVALID, 422);

  const ip = clientIp(req);
  try {
    const cfg = await readAuthConfig();
    if (!effectivePasswordEnabled(cfg) || !(await isGoogleOperational())) return json(INVALID, 401);

    const challenge = await takeLinkAttempt(token); // atomic: one try spent, whatever the answer
    if (!challenge) {
      const res = json(INVALID, 401);
      clearLinkChallengeCookie(res);
      return res;
    }

    const windowSeconds = cfg["auth.attempt_window_minutes"] * 60;
    const [emailState, ipState] = await Promise.all([
      hitThrottle("login:email", challenge.email, cfg["auth.max_attempts"], windowSeconds),
      hitThrottle("login:ip", ip, cfg["auth.max_attempts_per_ip"], windowSeconds),
    ]);
    if (!emailState.allowed || !ipState.allowed) {
      const retryAfter = Math.max(...[emailState, ipState].filter((s) => !s.allowed).map((s) => s.retryAfterSeconds));
      return json({ success: false, message: "Too many sign-in attempts. Please try again later." }, 429, { "Retry-After": String(retryAfter) });
    }

    const user = await prisma.user.findUnique({ where: { id: challenge.userId } });
    const eligible = Boolean(user && canSignIn(user));
    const matches = await verifyPasswordUniform(password, eligible ? user!.passwordHash : null); // one bcrypt on every path
    if (!user || !eligible || !matches) {
      await recordSecurityEvent({ actorId: null, action: "auth.login_failed", resourceType: "account", resourceId: user?.id ?? null, details: { reason: matches ? "inactive" : "link_bad_password" } }).catch((error) => logAuthInfra("audit", error));
      return json(INVALID, 401);
    }

    try {
      await prisma.$transaction(async (tx) => {
        if (!(await consumeLinkChallenge(tx, challenge.id, new Date()))) throw new IdentityConflictError("user_has_identity"); // spent by a concurrent request
        await linkIdentity(tx, { userId: user.id, provider: "google", subject: challenge.subject, email: challenge.email, now: new Date() });
        await recordSecurityEvent({ actorId: user.id, action: "auth.identity_linked", resourceType: "account", resourceId: user.id, details: { provider: "google", how: "password_proof" } }, tx);
      });
    } catch (error) {
      if (error instanceof IdentityConflictError) {
        const res = json(INVALID, 409);
        clearLinkChallengeCookie(res);
        return res;
      }
      throw error;
    }

    const { jti } = await createSession(user.id, user.sessionVersion, user.mustChangePassword, "google");
    await markReauthenticated(jti).catch((error) => logAuthInfra("session_create", error)); // the password was just proven
    await Promise.all([clearThrottle("login:email", [challenge.email]), refundThrottle("login:ip", ip, ipState.windowStart)]).catch((error) => logAuthInfra("throttle", error));
    await recordSecurityEvent({ actorId: user.id, action: "auth.sso_login", resourceType: "account", resourceId: user.id, details: { provider: "google", first_link: true } }).catch((error) => logAuthInfra("audit", error));

    const res = json({ success: true, must_change_password: user.mustChangePassword }, 200);
    clearLinkChallengeCookie(res);
    return res;
  } catch (error) {
    logAuthInfra("link_challenge", error);
    return json({ success: false, message: "Sign-in is temporarily unavailable. Please try again in a moment." }, 503, { "Retry-After": "5" });
  }
}
