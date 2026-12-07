import { NextResponse } from "next/server";
import { destroySession, getCurrentUser, getSessionId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { revokeSession } from "@/lib/sessions";
import { logAuthInfra } from "@/lib/authLog";

export async function POST() {
  // If the account or session cannot be verified right now we still honour the request to sign out on this device; the
  // user is told when the server side could not be confirmed.
  const user = await getCurrentUser().catch(() => null);
  const sessionId = await getSessionId();
  let revoked = true;
  if (sessionId) {
    try {
      // Revoke the server-side session, not just the browser's copy of the cookie: a copied cookie stops working too.
      await revokeSession(sessionId);
    } catch (error) {
      revoked = false;
      logAuthInfra("session_revoke", error);
    }
  }
  if (user && revoked) {
    await prisma.auditLog.create({ data: { userId: user.id, action: "auth.logout" } }).catch((error) => logAuthInfra("audit", error));
  }
  await destroySession();
  if (!revoked) {
    // Signed out in this browser, but the server could not end the session: say so rather than claim it did. The remedy is to
    // sign out again once the service is back, or change the password (which ends every session of the account).
    return NextResponse.json(
      { success: false, message: "You are signed out on this device, but the server could not confirm the session was ended. Please sign out again shortly." },
      { status: 503 }
    );
  }
  return NextResponse.json({ success: true });
}
