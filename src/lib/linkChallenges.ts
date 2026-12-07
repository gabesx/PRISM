import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * A pending "first-time link": Google proved WHO the visitor is (a verified `sub`), but the account they matched by email has a
 * password, so linking needs that password as well. Matching email alone never links anything.
 *
 *  - The challenge holds only what Google asserted (subject, email, hosted domain) and the account it points at. It carries no
 *    session and grants nothing by itself.
 *  - The browser holds a random token in an HttpOnly cookie; only its SHA-256 is stored.
 *  - SHORT-LIVED (10 min; the database refuses more than 15), SINGLE-USE (consumed atomically), and every password try, right
 *    or wrong, is counted ON THE CHALLENGE: after MAX_ATTEMPTS it is spent, so the password cannot be guessed through it.
 */

export const LINK_CHALLENGE_COOKIE = "link_challenge";
export const LINK_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const MAX_LINK_ATTEMPTS = 5;
export const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const PATH = "/";

export function setLinkChallengeCookie(res: NextResponse, token: string): void {
  res.cookies.set(LINK_CHALLENGE_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: PATH, maxAge: Math.floor(LINK_CHALLENGE_TTL_MS / 1000) });
}

export function clearLinkChallengeCookie(res: NextResponse): void {
  res.cookies.set(LINK_CHALLENGE_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: PATH, maxAge: 0 });
}

export type NewChallenge = { userId: number; subject: string; email: string; hostedDomain: string | null };

/** One open challenge per user: a new Google sign-in replaces the previous one. Returns the cookie token (never stored in clear). */
export async function createLinkChallenge(input: NewChallenge, now: Date = new Date()): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await prisma.$transaction([
    prisma.linkChallenge.deleteMany({ where: { userId: input.userId, consumedAt: null } }),
    prisma.linkChallenge.create({
      data: {
        id: randomUUID(),
        tokenHash: sha256(token),
        provider: "google",
        subject: input.subject,
        email: input.email.slice(0, 320),
        hostedDomain: input.hostedDomain,
        userId: input.userId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + LINK_CHALLENGE_TTL_MS),
      },
    }),
  ]);
  return token;
}

export type OpenChallenge = { id: string; userId: number; subject: string; email: string; hostedDomain: string | null };

/** What the link page may show: only the Google address, never the account's data. Null when there is no live challenge. */
export async function peekLinkChallenge(token: string, now: Date = new Date()): Promise<{ email: string } | null> {
  if (!LINK_TOKEN_PATTERN.test(token)) return null;
  const row = await prisma.linkChallenge.findUnique({ where: { tokenHash: sha256(token) }, select: { email: true, attempts: true, expiresAt: true, consumedAt: true } });
  if (!row || row.consumedAt !== null || row.expiresAt <= now || row.attempts >= MAX_LINK_ATTEMPTS) return null;
  return { email: row.email };
}

/**
 * Spend one password attempt, atomically: the counter moves only while the challenge is live and under the limit, so concurrent
 * guesses cannot exceed MAX_LINK_ATTEMPTS. Null = unknown, expired, used up.
 */
export async function takeLinkAttempt(token: string, now: Date = new Date()): Promise<OpenChallenge | null> {
  if (!LINK_TOKEN_PATTERN.test(token)) return null;
  const nowIso = now.toISOString();
  const rows = await prisma.$queryRaw<{ id: string; user_id: number; subject: string; email: string; hosted_domain: string | null }[]>`
    UPDATE link_challenges
    SET attempts = attempts + 1
    WHERE token_hash = ${sha256(token)}
      AND consumed_at IS NULL
      AND attempts < ${MAX_LINK_ATTEMPTS}
      AND expires_at > (${nowIso}::timestamptz AT TIME ZONE 'UTC')
    RETURNING id, user_id, subject, email, hosted_domain`;
  const r = rows[0];
  return r ? { id: r.id, userId: r.user_id, subject: r.subject, email: r.email, hostedDomain: r.hosted_domain } : null;
}

/** Spend the challenge for good (inside the transaction that links the identity). False when something else already did. */
export async function consumeLinkChallenge(db: Pick<typeof prisma, "linkChallenge">, id: string, now: Date): Promise<boolean> {
  const { count } = await db.linkChallenge.updateMany({ where: { id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
  return count === 1;
}

const HOUR = 60 * 60 * 1000;

/** Challenges that can never matter again. Run by the hourly cron. */
export async function purgeLinkChallenges(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - HOUR);
  const { count } = await prisma.linkChallenge.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }] } });
  return count;
}
