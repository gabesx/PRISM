import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, getSessionId, hasPassword, verifyPasswordUniform } from "@/lib/auth";
import { clearThrottle, hitThrottle } from "@/lib/authThrottle";
import { readAuthConfig } from "@/lib/config/authConfig";
import { clientIp } from "@/lib/clientIp";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { markReauthenticated } from "@/lib/reauth";

/** Prove it is still you (your password) before a sensitive account change. The proof lives in the session's server-side row. */
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number, headers: Record<string, string> = {}) => NextResponse.json(body, { status, headers: { ...noStore, ...headers } });

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  const sessionId = await getSessionId();
  if (!user) return json({ success: false, message: "Unauthenticated." }, 401);
  if (!sessionId) return json({ success: false, message: "Please sign in again." }, 409);

  let body: { password?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid request." }, 400);
  }
  const password = typeof body.password === "string" ? body.password : "";
  if (!hasPassword(user)) return json({ success: false, message: "This account has no password. Confirm with Google instead." }, 422);

  try {
    const cfg = await readAuthConfig();
    // The same budget as the sign-in form, per account: reauthentication is not a side door for guessing the password.
    const state = await hitThrottle("login:email", user.email, cfg["auth.max_attempts"], cfg["auth.attempt_window_minutes"] * 60);
    if (!state.allowed) return json({ success: false, message: "Too many attempts. Please try again later." }, 429, { "Retry-After": String(state.retryAfterSeconds) });
    const ipState = await hitThrottle("login:ip", clientIp(req), cfg["auth.max_attempts_per_ip"], cfg["auth.attempt_window_minutes"] * 60);
    if (!ipState.allowed) return json({ success: false, message: "Too many attempts. Please try again later." }, 429, { "Retry-After": String(ipState.retryAfterSeconds) });

    if (!(await verifyPasswordUniform(password, user.passwordHash))) {
      await recordSecurityEvent({ actorId: user.id, action: "auth.login_failed", resourceType: "account", resourceId: user.id, details: { reason: "reauth_bad_password" } }).catch((error) => logAuthInfra("audit", error));
      return json({ success: false, message: "Password is incorrect." }, 401);
    }
    await markReauthenticated(sessionId);
    await clearThrottle("login:email", [user.email]).catch((error) => logAuthInfra("throttle", error));
    await recordSecurityEvent({ actorId: user.id, action: "auth.reauthenticated", resourceType: "account", resourceId: user.id, details: { method: "password" } }).catch((error) => logAuthInfra("audit", error));
    return json({ success: true }, 200);
  } catch (error) {
    logAuthInfra("throttle", error);
    return json({ success: false, message: "Please try again in a moment." }, 503, { "Retry-After": "5" });
  }
}
