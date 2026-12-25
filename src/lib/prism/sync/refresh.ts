import { prisma } from "@/lib/db";
import { REFRESH_COOLDOWN_MS } from "../constants";
import { syncEnabled } from "../flags";
import { enqueue } from "./queue";

export type RefreshRequest = { status: "queued" } | { status: "cooldown"; retryAfterSeconds: number } | { status: "unavailable"; reason: "sync_off" | "paused" | "not_found" };

/**
 * Ask for one pull request to be re-read from GitHub now, ahead of everything else in the queue. The caller has already authorised the person for this
 * repository; this decides only whether a refresh makes sense. It reads nothing from GitHub itself: the queue worker does (syncMinuteTick).
 */
export async function requestRefresh(repositoryId: number, prNumber: number, now: Date = new Date()): Promise<RefreshRequest> {
  if (!(await syncEnabled())) return { status: "unavailable", reason: "sync_off" };
  const pr = await prisma.prismPullRequest.findFirst({
    where: { repositoryId, number: prNumber, repository: { status: "onboarded", installation: { status: "active" } } },
    select: { conversationSyncedAt: true, repository: { select: { syncState: { select: { pausedUntil: true } } } } },
  });
  if (!pr) return { status: "unavailable", reason: "not_found" };
  const paused = pr.repository.syncState?.pausedUntil;
  if (paused && paused > now) return { status: "unavailable", reason: "paused" };
  // conversationSyncedAt is written by a full refresh only; syncedAt also moves with the hourly list pass, which reads no comments.
  const wait = pr.conversationSyncedAt ? pr.conversationSyncedAt.getTime() + REFRESH_COOLDOWN_MS - now.getTime() : 0;
  if (wait > 0) return { status: "cooldown", retryAfterSeconds: Math.ceil(wait / 1000) };
  await enqueue(repositoryId, [prNumber], "webhook", { delayMs: 0, now });
  return { status: "queued" };
}
