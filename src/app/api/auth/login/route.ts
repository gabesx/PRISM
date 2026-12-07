import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createSession, verifyPasswordUniform } from "@/lib/auth";
import { clearThrottle, hitThrottle, refundThrottle } from "@/lib/authThrottle";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";
import { clientIp } from "@/lib/clientIp";
import { normalizeEmail } from "@/lib/accountId";
import { logAuthInfra, type AuthInfraStage } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";

// Online guessing budget. Per-email stops a targeted attack on one account; per-IP stops spraying one password across many
// accounts, and is counted separately so neither can stand in for the other. The limits come from configuration (defaults:
// 5 per email, 20 per IP, 15-minute window; the validators bound them so protection can be tuned but never switched off).
// Counters live in the database (lib/authThrottle.ts): they survive restarts and are shared by every instance.
//
// What a successful sign-in gives back: its own account's failure count (that account's owner just proved who they are), and
// the ONE attempt it added to the address's budget. It never clears the failures already counted against the address.

const TOO_MANY = {
  success: false,
  message: "Too many sign-in attempts. Please try again later.",
};

// Every way of failing to sign in looks the same from outside: unknown address, wrong password, an account that cannot use a
// password, a deactivated, pending, rejected or deleted account. The reason goes to the audit log only.
const INVALID = { success: false, message: "Invalid email or password." };

const UNAVAILABLE = {
  success: false,
  message: "Sign-in is temporarily unavailable. Please try again in a moment.",
};

/** The database could not do something authentication depends on. Not a wrong password: logged apart, and fails closed. */
function unavailable(stage: AuthInfraStage, error: unknown) {
  logAuthInfra(stage, error);
  return NextResponse.json(UNAVAILABLE, { status: 503, headers: { "Retry-After": "5" } });
}

type FailureReason = "unknown_account" | "bad_password" | "no_password" | "inactive" | "deleted" | "pending" | "rejected";

/** Only a short hash of what was typed is audited: people paste passwords into the email box, and it is attacker-controlled text. */
const attempted = (email: string) => createHash("sha256").update(email).digest("hex").slice(0, 12);

export async function POST(req: NextRequest) {
  let body: { email?: unknown; password?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return NextResponse.json(
      { success: false, message: "Email and password are required." },
      { status: 422 }
    );
  }

  const ip = clientIp(req);

  let cfg;
  let emailState;
  let ipState;
  try {
    cfg = await readAuthConfig();
    const windowSeconds = cfg["auth.attempt_window_minutes"] * 60;
    // Counted BEFORE any password work, so a locked-out key never reaches bcrypt (which is deliberately expensive and would
    // otherwise be a DoS lever) and concurrent guesses cannot slip past the budget while earlier ones are still checking.
    [emailState, ipState] = await Promise.all([
      hitThrottle("login:email", email, cfg["auth.max_attempts"], windowSeconds),
      hitThrottle("login:ip", ip, cfg["auth.max_attempts_per_ip"], windowSeconds),
    ]);
  } catch (error) {
    return unavailable("throttle", error); // no counters, no sign-in: never fail open
  }
  if (!emailState.allowed || !ipState.allowed) {
    const retryAfter = Math.max(...[emailState, ipState].filter((s) => !s.allowed).map((s) => s.retryAfterSeconds));
    return NextResponse.json(TOO_MANY, {
      status: 429,
      headers: { "Retry-After": String(retryAfter) },
    });
  }

  // Password sign-in switched off (Google only): the same answer as any other failure. It is public anyway (the login page does
  // not offer the form); this stops a direct request. The emergency override AUTH_FORCE_PASSWORD_LOGIN turns it back on.
  if (!effectivePasswordEnabled(cfg)) {
    await recordSecurityEvent({ actorId: null, action: "auth.login_failed", resourceType: "account", details: { reason: "password_disabled", attempted: attempted(email) } }).catch((error) => logAuthInfra("audit", error));
    return NextResponse.json(INVALID, { status: 401 });
  }

  let user;
  let passwordMatches: boolean;
  try {
    user = await prisma.user.findFirst({ where: { email } });
    const eligible = Boolean(user && user.isActive && user.deletedAt === null && user.status === "active");
    // Exactly one bcrypt comparison on every path (against a throwaway hash when there is nothing real to compare), so the
    // time taken does not say whether the account exists or can use a password.
    passwordMatches = await verifyPasswordUniform(password, eligible ? user!.passwordHash : null);
  } catch (error) {
    return unavailable("user_lookup", error);
  }

  const reason: FailureReason | null = !passwordMatches
    ? !user
      ? "unknown_account"
      : user.deletedAt !== null
        ? "deleted"
        : !user.isActive
          ? "inactive"
          : user.status === "pending"
            ? "pending"
            : user.status === "rejected"
              ? "rejected"
              : !user.passwordHash
                ? "no_password"
                : "bad_password"
    : null;

  if (reason || !user) {
    // The audit trail is best effort here: a failure to record must not turn a refusal into an error or an answer that differs.
    await recordSecurityEvent({
      actorId: null,
      action: "auth.login_failed",
      resourceType: "account",
      resourceId: user?.id ?? null,
      details: { reason, ...(user ? {} : { attempted: attempted(email) }) },
    }).catch((error) => logAuthInfra("audit", error));
    return NextResponse.json(INVALID, { status: 401 });
  }

  try {
    await createSession(user.id, user.sessionVersion, user.mustChangePassword);
  } catch (error) {
    // createSession has already logged the stage; no cookie was issued.
    void error;
    return NextResponse.json(UNAVAILABLE, { status: 503, headers: { "Retry-After": "5" } });
  }

  // Success: that account's own failure state is reset, and this attempt's single count is given back to the address. The
  // address's accumulated failures stay, so a valid account cannot be used to reset a guessing budget.
  await Promise.all([clearThrottle("login:email", [email]), refundThrottle("login:ip", ip, ipState.windowStart)]).catch((error) => logAuthInfra("throttle", error));
  await prisma.auditLog
    .create({ data: { userId: user.id, action: "auth.login", details: JSON.stringify({ email }) } })
    .catch((error) => logAuthInfra("audit", error)); // the session exists; a failed audit write must not turn a success into an error

  return NextResponse.json({
    success: true,
    must_change_password: user.mustChangePassword,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
}
