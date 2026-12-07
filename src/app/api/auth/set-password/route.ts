import { NextRequest, NextResponse } from "next/server";
import { createSession, getCurrentUser, getSessionId, hasPassword, hashPassword } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { findIdentityForUser } from "@/lib/identities";
import { hasRecentReauth } from "@/lib/reauth";
import { revokeUserSessions } from "@/lib/sessions";

const MIN_PASSWORD_LENGTH = 8;
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: noStore });

/**
 * Give an account that has no password its first one, so it keeps a way in if Google is ever off. Only for a signed-in user who
 * has a linked Google account and has JUST proven it (a fresh Google login, server-side): a stolen session cookie alone cannot
 * add a password. Every other session is signed out; this one gets a fresh cookie.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  const sessionId = await getSessionId();
  if (!user) return json({ success: false, message: "Unauthenticated." }, 401);
  if (hasPassword(user)) return json({ success: false, message: "This account already has a password. Use Change password." }, 409);
  if (!(await findIdentityForUser(user.id, "google"))) return json({ success: false, message: "Connect a Google account first." }, 409);
  if (!(await hasRecentReauth(sessionId))) return json({ success: false, message: "Confirm with Google first.", reauth_required: true }, 403);

  let body: { newPassword?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid request." }, 400);
  }
  const next = typeof body.newPassword === "string" ? body.newPassword : "";
  if (next.length < MIN_PASSWORD_LENGTH) return json({ success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, 422);
  if (next.length > 1024) return json({ success: false, message: "Password is too long." }, 422);

  try {
    // Only while there is still no password: a concurrent request cannot overwrite one that was just set.
    const { count } = await prisma.user.updateMany({ where: { id: user.id, passwordHash: null }, data: { passwordHash: await hashPassword(next), sessionVersion: { increment: 1 }, mustChangePassword: false } });
    if (count !== 1) return json({ success: false, message: "This account already has a password." }, 409);
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    await revokeUserSessions(updated.id);
    await createSession(updated.id, updated.sessionVersion, false, "google");
    await recordSecurityEvent({ actorId: user.id, action: "auth.password_set", resourceType: "account", resourceId: user.id }).catch((error) => logAuthInfra("audit", error));
    return json({ success: true, message: "Password set." }, 200);
  } catch (error) {
    logAuthInfra("identity", error);
    return json({ success: false, message: "Please try again in a moment." }, 503);
  }
}
