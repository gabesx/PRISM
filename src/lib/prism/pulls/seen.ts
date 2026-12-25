import { prisma } from "@/lib/db";
import { findAuthorised } from "./authorised";

/**
 * Remember which version of a pull request this person has had in front of them: GitHub's timestamp of the copy their page showed, not the time of the visit.
 * Private to them. Never later than the copy we hold, and never moved back by an older tab. `cleared` says that it was marked as changed until now; null when
 * the person may not open the pull request.
 */
export async function markSeen(userId: number, id: number, shownUpdatedAt: Date): Promise<{ cleared: boolean } | null> {
  const pr = await findAuthorised(userId, id, { select: { id: true, updatedAtSrc: true, seen: { where: { userId }, select: { seenUpdatedAtSrc: true } } } });
  if (!pr) return null;
  const shown = shownUpdatedAt < pr.updatedAtSrc ? shownUpdatedAt : pr.updatedAtSrc;
  await prisma.$executeRaw`
    insert into prism_pr_seen (user_id, pull_request_id, seen_updated_at_src) values (${userId}, ${pr.id}, ${shown})
    on conflict (user_id, pull_request_id) do update set seen_updated_at_src = greatest(prism_pr_seen.seen_updated_at_src, excluded.seen_updated_at_src), seen_at = now()`;
  const before = pr.seen[0]?.seenUpdatedAtSrc;
  return { cleared: before !== undefined && before < pr.updatedAtSrc && shown >= pr.updatedAtSrc };
}
