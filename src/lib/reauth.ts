import { prisma } from "@/lib/db";

/**
 * Recent authentication, as TRUSTED SERVER-SIDE STATE: `user_sessions.reauth_at`, written only by the code that has just verified
 * the user (their password, or a Google sign-in that proved a fresh authentication). It is never read from the cookie or the
 * request, so a client cannot claim it. Required, server-side, before linking or unlinking an identity and before setting a first
 * password. A new session starts with none: signing in is not reauthenticating.
 */
export const REAUTH_WINDOW_MS = 5 * 60 * 1000;

export const markReauthenticated = (sessionId: string, now: Date = new Date()) =>
  prisma.userSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { reauthAt: now } });

export function isRecent(reauthAt: Date | null | undefined, now: Date): boolean {
  return reauthAt != null && now.getTime() - reauthAt.getTime() >= 0 && now.getTime() - reauthAt.getTime() < REAUTH_WINDOW_MS;
}

export async function hasRecentReauth(sessionId: string | null, now: Date = new Date()): Promise<boolean> {
  if (!sessionId) return false; // a legacy cookie has no row, so it can never have reauthenticated
  const row = await prisma.userSession.findUnique({ where: { id: sessionId }, select: { reauthAt: true, revokedAt: true } });
  return row !== null && row.revokedAt === null && isRecent(row.reauthAt, now);
}
