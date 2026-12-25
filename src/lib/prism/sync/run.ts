import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { PrismAppCredentials } from "../config";
import { forgetInstallationToken, installationToken, type FetchLike } from "../github/app";
import { errorCode, PrismGithubError } from "../github/errors";
import { PrismReader } from "../github/reader";
import { parsePermissions, permissionVerdict } from "../health";

// What every synchronisation job stands on: the repositories that may be read, a reader for one of them, its recorded state, the lease that keeps two passes
// off the same repository, and how an error becomes state. The jobs: passes.ts (backfill, incremental, sweep) and worker.ts (queue); engine.ts runs them.

export type SyncDeps = { creds: PrismAppCredentials; fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number; /** Requests per reader (default SYNC_REQUEST_BUDGET); lowered by tests. */ requestLimit?: number };
export const clock = (d: SyncDeps) => new Date((d.now ?? Date.now)());
export const DAY = 86_400_000;
const RUN_LEASE_MS = 10 * 60_000;

export type SyncRepo = { id: number; fullName: string; installationGithubId: bigint; permissionSet: "A" | "B" | null };

/** Repositories that may be synchronised: onboarded, in an active installation. `permissionSet` says what the installation currently holds. */
export async function syncableRepositories(): Promise<SyncRepo[]> {
  const rows = await prisma.prismRepository.findMany({
    where: { status: "onboarded", installation: { status: "active" } },
    select: { id: true, fullName: true, installation: { select: { githubId: true, permissions: true } } },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, installationGithubId: r.installation.githubId, permissionSet: permissionVerdict(parsePermissions(r.installation.permissions)).matches }));
}

export async function readerFor(repo: SyncRepo, deps: SyncDeps, requestLimit: number): Promise<PrismReader> {
  requestLimit = deps.requestLimit ?? requestLimit;
  // Phase B reads need the Phase B permissions. Without them GitHub would refuse; say so up front instead.
  if (repo.permissionSet !== "B") throw new PrismGithubError("forbidden", null);
  const token = await installationToken(repo.installationGithubId, { creds: deps.creds, fetch: deps.fetch, now: deps.now }, "B");
  return new PrismReader(token, { fetch: deps.fetch, sleep: deps.sleep, requestLimit, onUnauthorized: () => forgetInstallationToken(repo.installationGithubId) });
}

// ---------- state ----------

export async function ensureState(repositoryId: number) {
  return prisma.prismSyncState.upsert({ where: { repositoryId }, create: { repositoryId }, update: {} });
}

export async function setState(repositoryId: number, data: Prisma.PrismSyncStateUncheckedUpdateInput) {
  // The create branch carries the same data: a state row that does not exist yet must not lose the very thing being recorded (an error, a pause).
  await prisma.prismSyncState.upsert({ where: { repositoryId }, create: { ...(data as Prisma.PrismSyncStateUncheckedCreateInput), repositoryId }, update: data });
}

/** Take the per-repository run lease. False when another pass holds it (and it has not lapsed). */
export async function acquireRun(repositoryId: number, now: Date): Promise<string | null> {
  await ensureState(repositoryId);
  const token = randomUUID();
  const r = await prisma.prismSyncState.updateMany({
    where: { repositoryId, OR: [{ runLeaseExpiresAt: null }, { runLeaseExpiresAt: { lt: now } }] },
    data: { runLeaseToken: token, runLeaseExpiresAt: new Date(now.getTime() + RUN_LEASE_MS) },
  });
  return r.count === 1 ? token : null;
}

export async function releaseRun(repositoryId: number, token: string) {
  await prisma.prismSyncState.updateMany({ where: { repositoryId, runLeaseToken: token }, data: { runLeaseToken: null, runLeaseExpiresAt: null } });
}

export type Outcome = "ok" | "partial" | "paused" | "failed";
export type PassResult = { status: Outcome; prCount: number; requests: number; error: string | null };

/**
 * Translate an error from a pass into state. A rate limit that carries a wait pauses the repository until it passes; a spent request budget (a
 * rate-limited error WITHOUT a wait) just ends the pass early so the next tick continues; everything else is recorded by its code.
 */
export async function settle(repositoryId: number, e: unknown, now: Date): Promise<{ status: Outcome; code: string }> {
  if (e instanceof PrismGithubError && e.kind === "rate_limited") {
    if (e.retryAfterSeconds && e.retryAfterSeconds > 0) {
      await setState(repositoryId, { status: "paused", pausedUntil: new Date(now.getTime() + e.retryAfterSeconds * 1000), lastErrorCode: "rate_limited" });
      return { status: "paused", code: "rate_limited" };
    }
    return { status: "partial", code: "budget" };
  }
  const code = e instanceof Error && /^[a-z_]{1,40}$/.test(e.message) ? e.message : errorCode(e);
  await setState(repositoryId, { status: "error", lastErrorCode: code });
  return { status: "failed", code };
}

export async function recordRun(repositoryId: number, kind: "backfill" | "incremental" | "sweep", startedAt: Date, result: PassResult, finishedAt: Date) {
  await prisma.prismSyncRun.create({ data: { repositoryId, kind, status: result.status === "ok" ? "ok" : result.status, startedAt, finishedAt, prCount: result.prCount, requestCount: result.requests, errorCode: result.error } });
}
