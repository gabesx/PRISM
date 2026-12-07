import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * External identities. The durable key is (provider, subject): Google's own account identifier, never an email address, which
 * can change or be recycled. The database enforces both uniqueness rules (a subject belongs to one user; a user has one identity
 * per provider), so concurrent attempts to link cannot create a duplicate: one wins, the other gets a conflict.
 */

export type IdentityProvider = "google";

export class IdentityConflictError extends Error {
  constructor(readonly kind: "subject_taken" | "user_has_identity") {
    super(kind);
    this.name = "IdentityConflictError";
  }
}

type Db = Pick<Prisma.TransactionClient, "userIdentity">;

export const findIdentityBySubject = (provider: IdentityProvider, subject: string, db: Db = prisma) =>
  db.userIdentity.findUnique({ where: { provider_subject: { provider, subject } } });

export const findIdentityForUser = (userId: number, provider: IdentityProvider, db: Db = prisma) =>
  db.userIdentity.findUnique({ where: { userId_provider: { userId, provider } } });

/** Attach an identity to a user. Throws IdentityConflictError when either unique rule would be broken. */
export async function linkIdentity(db: Db, input: { userId: number; provider: IdentityProvider; subject: string; email: string; now: Date }) {
  try {
    return await db.userIdentity.create({
      data: { userId: input.userId, provider: input.provider, subject: input.subject, emailAtLink: input.email.slice(0, 320), linkedAt: input.now, lastLoginAt: input.now },
    });
  } catch (error) {
    const e = error as { code?: string; meta?: { target?: unknown } };
    if (e.code === "P2002") {
      const target = JSON.stringify(e.meta?.target ?? "");
      throw new IdentityConflictError(target.includes("subject") ? "subject_taken" : "user_has_identity");
    }
    throw error;
  }
}

export const touchIdentityLogin = (id: number, now: Date) => prisma.userIdentity.update({ where: { id }, data: { lastLoginAt: now } });
