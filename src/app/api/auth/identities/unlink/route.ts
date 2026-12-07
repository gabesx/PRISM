import { NextResponse } from "next/server";
import { getCurrentUser, getSessionId, hasPassword } from "@/lib/auth";
import { AdminLockoutError, withAdminAccessGuard } from "@/lib/adminAccess";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { hasRecentReauth } from "@/lib/reauth";

/**
 * Disconnect your own Google account. Needs a recent reauthentication (server-side), a password you can still sign in with
 * (never remove the last way in), and, for an administrator, at least one working administrator afterwards. Existing sessions
 * stay valid: signing in is not what this changes.
 */
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: noStore });

export async function POST() {
  const user = await getCurrentUser();
  const sessionId = await getSessionId();
  if (!user) return json({ success: false, message: "Unauthenticated." }, 401);
  if (!(await hasRecentReauth(sessionId))) return json({ success: false, message: "Confirm it is you first.", reauth_required: true }, 403);

  try {
    const cfg = await readAuthConfig();
    if (!hasPassword(user) || !effectivePasswordEnabled(cfg)) {
      return json({ success: false, message: "Set a password first: Google is your only way to sign in." }, 422);
    }
    const removed = await withAdminAccessGuard([{ userId: user.id, removeIdentity: true }], async (tx) => {
      const { count } = await tx.userIdentity.deleteMany({ where: { userId: user.id, provider: "google" } });
      if (count > 0) await recordSecurityEvent({ actorId: user.id, action: "auth.identity_unlinked", resourceType: "account", resourceId: user.id, details: { provider: "google", by: "self" } }, tx);
      return count;
    });
    if (removed === 0) return json({ success: false, message: "No Google account is connected." }, 404);
    return json({ success: true }, 200);
  } catch (error) {
    if (error instanceof AdminLockoutError) return json({ success: false, message: "That would leave no administrator able to sign in." }, 422);
    logAuthInfra("identity", error);
    return json({ success: false, message: "Please try again in a moment." }, 503);
  }
}
