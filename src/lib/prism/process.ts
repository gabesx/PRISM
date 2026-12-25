import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { isPullRequestEvent } from "./constants";
import { allowedAccountLogin, prismEnabled, syncEnabled } from "./flags";
import type { FetchLike } from "./github/app";
import { PrismGithubError } from "./github/errors";
import { claimDeliveries, completeDelivery, failDelivery, pruneDeliveries, type ClaimedDelivery } from "./inbox";
import { runReconciliationFromEnv, upsertInstallation } from "./installations";
import { enqueue } from "./sync/queue";
import { housekeeping, syncHourlyTick } from "./sync/tick";
import type { MinimalPayload } from "./webhook";

// Webhook processing: the leased worker that turns stored deliveries into state. Handlers are IDEMPOTENT (a delivery may be processed twice
// after a crash) and treat the payload as a hint: for installation events they apply the state change the payload names and then re-read the
// truth from GitHub (reconcileOne), so a lost or reordered delivery cannot leave the database wrong for long.

export type ProcessDeps = { fetch?: FetchLike };

function parsePayload(raw: string): MinimalPayload | null {
  try {
    const p = JSON.parse(raw) as MinimalPayload;
    return p && typeof p === "object" && "repositoryCounts" in p ? p : null;
  } catch {
    return null;
  }
}

async function handleInstallationEvent(row: ClaimedDelivery, deps: ProcessDeps): Promise<void> {
  const payload = parsePayload(row.payload);
  const inst = payload?.installation;
  if (!payload || !inst) throw new Error("payload");
  const account = await allowedAccountLogin();
  // Not the trusted account (or none chosen yet): nothing to apply. Reconciliation decides what is trusted, so nothing is lost by skipping.
  if (account === "" || inst.accountLogin.toLowerCase() !== account) return;

  if (row.event === "installation" && row.action === "deleted") {
    const local = await prisma.prismInstallation.findUnique({ where: { githubId: BigInt(inst.id) }, select: { id: true } });
    if (!local) return;
    await prisma.$transaction(async (tx) => {
      await tx.prismInstallation.update({ where: { id: local.id }, data: { status: "uninstalled" } });
      await tx.prismRepository.updateMany({ where: { installationId: local.id, status: { not: "removed" } }, data: { status: "removed", inaccessibleSince: new Date() } });
      await recordSecurityEvent({ actorId: null, action: "prism.installation_changed", resourceType: "prism_installation", resourceId: local.id, after: { status: "uninstalled" }, details: { via: "webhook" } }, tx);
    });
    return;
  }

  const suspended = row.event === "installation" && row.action === "suspend";
  await upsertInstallation({
    githubId: inst.id,
    accountLogin: inst.accountLogin,
    accountType: inst.accountType,
    suspended,
    repositorySelection: inst.repositorySelection ?? "selected",
    // Permissions are re-read from GitHub by the reconciliation below; keep what we have until then.
    permissions: JSON.parse((await prisma.prismInstallation.findUnique({ where: { githubId: BigInt(inst.id) }, select: { permissions: true } }))?.permissions ?? "{}"),
  });

  // Re-read the truth from GitHub: the installation list (with its permissions) and every repository list. Failing here throws, so the delivery
  // is retried by a later pass instead of being marked done on the strength of a payload alone.
  const result = await runReconciliationFromEnv(deps.fetch);
  if (!result.ok) throw new Error(result.error ?? "reconcile_failed");
}

/**
 * A pull request event is only a hint that something changed: mark the pull requests it names (and the ones whose head commit it names) dirty. The
 * queue worker re-reads GitHub, so duplicates and out-of-order events collapse into one refresh and can never write stale data.
 */
async function handlePullRequestEvent(row: ClaimedDelivery): Promise<void> {
  const payload = parsePayload(row.payload);
  const repoGithubId = payload?.repository?.id;
  if (!payload || !repoGithubId || !(await syncEnabled())) return;
  const repo = await prisma.prismRepository.findUnique({ where: { githubId: BigInt(repoGithubId) }, select: { id: true, status: true, installation: { select: { status: true } } } });
  // A repository that is not onboarded (or whose installation is not active) is not ours to read: the event is finished without effect.
  if (!repo || repo.status !== "onboarded" || repo.installation.status !== "active") return;
  const numbers = new Set(payload.pullRequestNumbers ?? []);
  if (payload.headSha) {
    for (const pr of await prisma.prismPullRequest.findMany({ where: { repositoryId: repo.id, headSha: payload.headSha }, select: { number: true } })) numbers.add(pr.number);
  }
  const checksOnly = row.event === "check_run" || row.event === "check_suite" || row.event === "status";
  await enqueue(repo.id, [...numbers], checksOnly ? "checks" : "webhook");
}

export async function processDelivery(row: ClaimedDelivery, deps: ProcessDeps = {}): Promise<void> {
  if (isPullRequestEvent(row.event)) return handlePullRequestEvent(row);
  switch (row.event) {
    case "ping":
      return;
    case "installation":
    case "installation_repositories":
      return handleInstallationEvent(row, deps);
    default:
      return; // not an accepted event: nothing to do (intake never stores one)
  }
}

/** A short stable code for a failed delivery: GitHub failure kinds, or the short snake_case reasons raised in this file. Never free text. */
function failureCode(e: unknown): string {
  if (e instanceof PrismGithubError) return e.kind;
  return e instanceof Error && /^[a-z_]{1,40}$/.test(e.message) ? e.message : "error";
}

export type SweepResult = { claimed: number; done: number; failed: number; pruned: number };

/**
 * One worker pass: claim a batch under a lease, process each, complete or release it. Called by the in-process ticker, the hourly cron call and
 * (right after intake) the webhook route. A worker that dies mid-delivery simply lets its lease lapse; the next pass takes the delivery over.
 */
export async function sweepInbox(deps: ProcessDeps = {}, now: Date = new Date()): Promise<SweepResult> {
  const claimed = await claimDeliveries(10, now);
  let done = 0;
  let failed = 0;
  for (const row of claimed) {
    try {
      await processDelivery(row, deps);
      if (await completeDelivery(row.id, row.leaseToken, new Date())) done++;
    } catch (e) {
      await failDelivery(row.id, row.leaseToken, row.attempts, failureCode(e), new Date());
      failed++;
    }
  }
  return { claimed: claimed.length, done, failed, pruned: 0 };
}

/**
 * The hourly tick (cron): drain the inbox, reconcile installations and repositories with GitHub, run the pull request passes (backfill, incremental,
 * nightly sweep: only while sync is on), and housekeeping (retention purge, orphan checks, dead letters, old deliveries). Each part is independent: one that
 * fails is named in `problems` (short codes, for the scheduler to log) and the others still run.
 */
export async function prismTick(deps: ProcessDeps = {}, now: Date = new Date()) {
  // Dark until an administrator switches PRISM on: no GitHub call, nothing processed (intake is closed too, so there is nothing new to drain).
  if (!(await prismEnabled())) return { sweep: { claimed: 0, done: 0, failed: 0, pruned: 0 } as SweepResult, reconcile: { ok: true, error: "disabled" as string | null }, pruned: 0, sync: null, housekeeping: null, problems: [] as string[] };
  const problems: string[] = [];
  const part = async <T, F>(name: string, run: () => Promise<T>, fallback: F): Promise<T | F> => {
    try {
      return await run();
    } catch (e) {
      problems.push(`${name}: ${failureCode(e)}`);
      return fallback;
    }
  };
  const sweep = await part("inbox", () => sweepInbox(deps, now), { claimed: 0, done: 0, failed: 0, pruned: 0 } as SweepResult);
  const reconcile = await part("reconcile", () => runReconciliationFromEnv(deps.fetch), null);
  if (reconcile && !reconcile.ok) problems.push(`reconcile: ${reconcile.error ?? "error"}`);
  const pruned = await part("old deliveries", () => pruneDeliveries(now), 0);
  const sync = await part("sync", () => syncHourlyTick(deps.fetch), null);
  for (const p of sync?.passes ?? []) if (p.status === "failed") problems.push(`sync of repository ${p.repositoryId}: ${p.error ?? "error"}`);
  const keeping = await part("housekeeping", () => housekeeping(now), null);
  return { sweep, reconcile: { ok: reconcile?.ok ?? false, error: reconcile ? reconcile.error : "error" }, pruned, sync, housekeeping: keeping, problems };
}
