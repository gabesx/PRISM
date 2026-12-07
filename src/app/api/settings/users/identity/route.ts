import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { canManageAccount } from "@/lib/roles/delegation";
import { prisma } from "@/lib/db";
import { AdminLockoutError, withAdminAccessGuard } from "@/lib/adminAccess";
import { logAuthInfra } from "@/lib/authLog";
import { recordSecurityEvent } from "@/lib/audit/security";
import { revokeUserSessions } from "@/lib/sessions";

/**
 * An administrator disconnects a user's Google account (a lost or compromised Google account). Confirmed explicitly, audited,
 * guarded so the last working administrator cannot be cut off, and it signs the user out everywhere: whoever held that Google
 * account loses whatever it opened. Linking again later needs the account's password. Linking for a passwordless account on
 * someone's behalf is not part of this change.
 */
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: noStore });

export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) return json({ success: false, message: "Forbidden." }, 403);

  let body: { userId?: unknown; confirm?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid request." }, 400);
  }
  const userId = typeof body.userId === "number" && Number.isInteger(body.userId) && body.userId > 0 ? body.userId : null;
  if (userId === null) return json({ success: false, message: "Invalid request." }, 400);
  if (body.confirm !== true) return json({ success: false, message: "Confirm the removal first." }, 422);

  try {
    const target = await prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, role: true } });
    if (!target) return json({ success: false, message: "User not found." }, 404);
    const verdict = await canManageAccount(actor, target);
    if (!verdict.ok) return json({ success: false, message: verdict.message }, 403);
    const removed = await withAdminAccessGuard([{ userId, removeIdentity: true }], async (tx) => {
      const { count } = await tx.userIdentity.deleteMany({ where: { userId, provider: "google" } });
      if (count > 0) await recordSecurityEvent({ actorId: actor.id, action: "auth.identity_unlinked", resourceType: "account", resourceId: userId, details: { provider: "google", by: "admin" } }, tx);
      return count;
    });
    if (removed === 0) return json({ success: false, message: "No Google account is connected." }, 404);
    await revokeUserSessions(userId).catch((error) => logAuthInfra("session_revoke", error));
    return json({ success: true }, 200);
  } catch (error) {
    if (error instanceof AdminLockoutError) return json({ success: false, message: "That would leave no administrator able to sign in." }, 422);
    logAuthInfra("identity", error);
    return json({ success: false, message: "Please try again in a moment." }, 503);
  }
}
