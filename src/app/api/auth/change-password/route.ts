import { NextRequest, NextResponse } from "next/server";
import { createSession, getCurrentUser, hasPassword, hashPassword, verifyPassword } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { revokeUserSessions } from "@/lib/sessions";
import { effectivePasswordEnabled, readAuthConfig } from "@/lib/config/authConfig";

const MIN_PASSWORD_LENGTH = 8;

/** Self-service password change — requires the current password. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ success: false, message: "Unauthenticated." }, { status: 401 });
  }

  // Password sign-in is off: there is no password to change (the form is hidden). A forced change is still allowed, or that person would be locked out.
  if (!user.mustChangePassword && !effectivePasswordEnabled(await readAuthConfig())) {
    return NextResponse.json({ success: false, message: "Password sign-in is turned off, so there is no password to change." }, { status: 403 });
  }

  let body: { currentPassword?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  // An account with no password (SSO-only) has nothing to "change"; setting a first password needs its own
  // recently-reauthenticated flow, not this one.
  if (!hasPassword(user)) {
    return NextResponse.json(
      { success: false, message: "This account has no password yet. Use Set a password on My account." },
      { status: 422 }
    );
  }

  const current = body.currentPassword ?? "";
  const next = body.newPassword ?? "";
  if (!(await verifyPassword(current, user.passwordHash))) {
    return NextResponse.json(
      { success: false, message: "Current password is incorrect." },
      { status: 422 }
    );
  }
  if (next.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { success: false, message: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
      { status: 422 }
    );
  }
  if (next === current) {
    return NextResponse.json(
      { success: false, message: "New password must differ from the current one." },
      { status: 422 }
    );
  }

  // Bumping sessionVersion invalidates every cookie minted with the old
  // password — including any an attacker holds. The caller then gets a fresh
  // cookie at the new version so they are not signed out of their own device.
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(next),
      sessionVersion: { increment: 1 },
      mustChangePassword: false,
    },
  });
  // sessionVersion already invalidates every older cookie; revoking the rows makes it explicit and immediate in the table.
  await revokeUserSessions(updated.id);
  await createSession(updated.id, updated.sessionVersion, false);
  await prisma.auditLog.create({
    data: { userId: user.id, action: "auth.password_changed" },
  });
  return NextResponse.json({ success: true, message: "Password updated." });
}
