import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { docHref } from "./href";
import { safeRepoPath } from "./paths";
import { isSafeRef } from "./github";

// The documents a person opened or pinned: pointers only, never content. EVERY query is limited to `userId`, so nobody can read or change someone else's
// list. Being listed grants nothing: opening an entry asks GitHub again with the person's own token. A row is only created after GitHub has shown them the
// document, with the repository name GitHub gave; a client can pin or unpin such a row but never create one.

export const MAX_RECENT = 50;
export const MAX_PINNED = 50;

export type DocEntry = { repositoryId: string; repoFullName: string; path: string; /** Null on the default branch. */ ref: string | null; pinned: boolean; openedAt: string; href: string };

/** Identifies a document within a repository: path and branch together can exceed what PostgreSQL can index. */
export const locationKey = (ref: string | null, path: string): string => createHash("sha256").update(`${ref ?? ""}\0${path}`).digest("hex");
const where = (userId: number, repoId: string, ref: string | null, path: string) => ({ userId, repositoryGithubId: BigInt(repoId), locationKey: locationKey(ref, path) });

/** Remember that this person opened a document they have just been shown. `githubUserId` is the account GitHub answered. */
export async function recordOpened(userId: number, githubUserId: string, d: { repoId: string; repoFullName: string; path: string; ref: string | null }): Promise<void> {
  const key = where(userId, d.repoId, d.ref, d.path);
  const openedAt = new Date();
  const row = await prisma.prismDocEntry.upsert({
    where: { userId_repositoryGithubId_locationKey: key },
    create: { ...key, repoFullName: d.repoFullName, path: d.path, ref: d.ref ?? "", openedAt },
    update: { repoFullName: d.repoFullName, openedAt },
    select: { id: true },
  });
  // The person may have disconnected, or linked another account, while the page was loading. That removes the connection first and the list second, so
  // whichever of the two came last, no row of the old account is left.
  const c = await prisma.prismGithubConnection.findUnique({ where: { userId }, select: { githubUserId: true } });
  if (c?.githubUserId.toString() !== githubUserId) {
    await prisma.prismDocEntry.deleteMany({ where: { id: row.id, userId } });
    return;
  }
  const old = await prisma.prismDocEntry.findMany({ where: { userId, pinnedAt: null }, orderBy: [{ openedAt: "desc" }, { id: "desc" }], skip: MAX_RECENT, select: { id: true } });
  if (old.length) await prisma.prismDocEntry.deleteMany({ where: { userId, pinnedAt: null, id: { in: old.map((o) => o.id) } } });
}

/** Pinned documents (newest pin first), then the recently opened ones. */
export async function listEntries(userId: number): Promise<DocEntry[]> {
  const linked = await prisma.prismGithubConnection.findUnique({ where: { userId }, select: { userId: true } });
  if (!linked) return [];
  const [pinned, recent] = await Promise.all([
    prisma.prismDocEntry.findMany({ where: { userId, pinnedAt: { not: null } }, orderBy: [{ pinnedAt: "desc" }, { id: "desc" }], take: MAX_PINNED }),
    prisma.prismDocEntry.findMany({ where: { userId, pinnedAt: null }, orderBy: [{ openedAt: "desc" }, { id: "desc" }], take: MAX_RECENT }),
  ]);
  return [...pinned, ...recent].map((e) => {
    const repositoryId = e.repositoryGithubId.toString();
    const ref = e.ref || null;
    return { repositoryId, repoFullName: e.repoFullName, path: e.path, ref, pinned: e.pinnedAt !== null, openedAt: e.openedAt.toISOString(), href: docHref(repositoryId, e.path, "", ref) };
  });
}

export async function isPinned(userId: number, repoId: string, path: string, ref: string | null): Promise<boolean> {
  return (await prisma.prismDocEntry.count({ where: { ...where(userId, repoId, ref, path), pinnedAt: { not: null } } })) > 0;
}

export type PinResult = "ok" | "not_found" | "too_many";
/** Pin or unpin a document this person has opened. */
export async function setPinned(userId: number, d: { repoId: string; path: string; ref: string | null }, pinned: boolean): Promise<PinResult> {
  const key = where(userId, d.repoId, d.ref, d.path);
  if (pinned) {
    const others = await prisma.prismDocEntry.count({ where: { userId, pinnedAt: { not: null }, NOT: key } });
    if (others >= MAX_PINNED) return "too_many";
  }
  const { count } = await prisma.prismDocEntry.updateMany({ where: key, data: { pinnedAt: pinned ? new Date() : null } });
  return count > 0 ? "ok" : "not_found";
}

/** The document named in a request, or null when it is malformed. */
export function entryTarget(body: Record<string, unknown>, repoId: string | null): { repoId: string; path: string; ref: string | null } | null {
  const path = safeRepoPath(body.path);
  const ref = body.ref === undefined || body.ref === null || body.ref === "" ? null : body.ref;
  if (!repoId || !path || (ref !== null && !isSafeRef(ref))) return null;
  return { repoId, path, ref };
}

/** Forget the whole list: the person disconnected GitHub or linked another account. */
export async function forgetEntries(userId: number): Promise<void> {
  await prisma.prismDocEntry.deleteMany({ where: { userId } });
}
