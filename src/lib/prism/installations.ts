import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { loadAppCredentials, loadConfigStatus } from "./appConfig";
import type { PrismAppCredentials } from "./config";
import { PRISM_ENABLED_KEY, PRISM_SYNC_ENABLED_KEY } from "./constants";
import { allowedAccountLogin } from "./flags";
import { createAppJwt, forgetInstallationToken, installationToken, type FetchLike } from "./github/app";
import { listAppInstallations, listInstallationRepositories, type InstallationInfo } from "./github/client";
import { errorCode, PrismGithubError } from "./github/errors";
import { judgeHealth, parsePermissions, permissionVerdict, type HealthState } from "./health";
import { inboxStats } from "./inbox";
import { syncStatus, type RepoSyncStatus } from "./sync/status";
import type { QueueStats } from "./sync/queue";
import { getSetting } from "@/lib/settings";

// Installation state and reconciliation. Webhooks keep this current in near real time, but they are an optimisation, not the source of truth:
// reconciliation (cron, the in-process ticker, the "Check now" button, and after every installation webhook) asks GitHub for the installation
// list and each installation's repository list and makes the database match. A missed or failed delivery is therefore repaired without
// depending on GitHub redelivery. Read-only against GitHub.

export type ReconcileDeps = { creds: PrismAppCredentials; fetch?: FetchLike; now?: () => number };
const nowOf = (d: ReconcileDeps) => new Date((d.now ?? Date.now)());

type InstallationRow = { id: number; githubId: bigint };

async function markInstallationDeleted(inst: InstallationRow, actorId: number | null): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const cur = await tx.prismInstallation.findUnique({ where: { id: inst.id }, select: { status: true } });
    if (!cur || cur.status === "uninstalled") return;
    await tx.prismInstallation.update({ where: { id: inst.id }, data: { status: "uninstalled", lastCheckedAt: now } });
    await tx.prismRepository.updateMany({ where: { installationId: inst.id, status: { not: "removed" } }, data: { status: "removed", inaccessibleSince: now } });
    await recordSecurityEvent({ actorId, action: "prism.installation_changed", resourceType: "prism_installation", resourceId: inst.id, after: { status: "uninstalled" } }, tx);
  });
  forgetInstallationToken(inst.githubId);
}

/** Upsert one installation as GitHub describes it. Records an audit event when its status changes. Returns the local row. */
export async function upsertInstallation(info: InstallationInfo): Promise<{ id: number; githubId: bigint; status: string }> {
  const githubId = BigInt(info.githubId);
  const status = info.suspended ? "suspended" : "active";
  const existing = await prisma.prismInstallation.findUnique({ where: { githubId }, select: { id: true, status: true } });
  const data = {
    accountLogin: info.accountLogin,
    accountType: info.accountType,
    status,
    repositorySelection: info.repositorySelection,
    permissions: JSON.stringify(info.permissions),
  };
  const row = existing
    ? await prisma.prismInstallation.update({ where: { id: existing.id }, data, select: { id: true, githubId: true, status: true } })
    : await prisma.prismInstallation.create({ data: { githubId, ...data }, select: { id: true, githubId: true, status: true } });
  if (!existing || existing.status !== status) {
    await recordSecurityEvent({
      actorId: null,
      action: "prism.installation_changed",
      resourceType: "prism_installation",
      resourceId: row.id,
      before: existing ? { status: existing.status } : undefined,
      after: { status },
      details: { account: info.accountLogin },
    });
  }
  return row;
}

/** Make the repositories of one installation match what GitHub lists for it. New ones are `discovered` (no access); vanished ones become `removed`. */
async function reconcileRepositories(inst: InstallationRow, deps: ReconcileDeps): Promise<{ seen: number; removed: number }> {
  const now = nowOf(deps);
  const token = await installationToken(inst.githubId, deps);
  const { repositories, complete } = await listInstallationRepositories(token, { fetch: deps.fetch });
  for (const r of repositories) {
    const githubId = BigInt(r.githubId);
    const existing = await prisma.prismRepository.findUnique({ where: { githubId }, select: { id: true, status: true } });
    if (!existing) {
      await prisma.prismRepository.create({
        data: { githubId, installationId: inst.id, fullName: r.fullName, isPrivate: r.isPrivate, isArchived: r.isArchived, defaultBranch: r.defaultBranch, lastSeenAt: now },
      });
    } else {
      await prisma.prismRepository.update({
        where: { id: existing.id },
        data: {
          installationId: inst.id,
          fullName: r.fullName,
          isPrivate: r.isPrivate,
          isArchived: r.isArchived,
          defaultBranch: r.defaultBranch,
          lastSeenAt: now,
          // A repository that left and came back is a NEW decision: it returns as `discovered`, so access must be granted again on purpose.
          ...(existing.status === "removed" ? { status: "discovered", onboardedByUserId: null, onboardedAt: null } : {}),
        },
      });
    }
  }
  let removed = 0;
  // Only when the listing was complete: a cut-off list must never read as "everything else was removed".
  if (complete) {
    const ids = repositories.map((r) => BigInt(r.githubId));
    const gone = await prisma.prismRepository.findMany({ where: { installationId: inst.id, status: { not: "removed" }, githubId: { notIn: ids } }, select: { id: true, fullName: true } });
    for (const g of gone) {
      await prisma.$transaction(async (tx) => {
        await tx.prismRepository.update({ where: { id: g.id }, data: { status: "removed", inaccessibleSince: now } });
        await recordSecurityEvent({ actorId: null, action: "prism.repository_removed", resourceType: "prism_repository", resourceId: g.id, details: { repository: g.fullName } }, tx);
      });
      removed++;
    }
  }
  return { seen: repositories.length, removed };
}

async function recordCheck(installationId: number, ok: boolean, code: string | null, now: Date): Promise<void> {
  await prisma.prismInstallation.update({
    where: { id: installationId },
    data: ok ? { lastCheckedAt: now, lastOkAt: now, lastReconciledAt: now, lastErrorCode: null } : { lastCheckedAt: now, lastErrorCode: code },
  });
}

/** Reconcile one installation's repositories and record the outcome on the installation row. A 404 from GitHub means the installation is gone. */
export async function reconcileOne(inst: InstallationRow, deps: ReconcileDeps): Promise<{ ok: boolean; error: string | null }> {
  const now = nowOf(deps);
  try {
    await reconcileRepositories(inst, deps);
    await recordCheck(inst.id, true, null, now);
    return { ok: true, error: null };
  } catch (e) {
    const code = errorCode(e);
    if (e instanceof PrismGithubError && e.kind === "not_found") await markInstallationDeleted(inst, null);
    else {
      // A token GitHub refused must not be served from the cache again: the next run mints a fresh one.
      if (e instanceof PrismGithubError && (e.kind === "unauthorized" || e.kind === "forbidden")) forgetInstallationToken(inst.githubId);
      await recordCheck(inst.id, false, code, now);
    }
    return { ok: false, error: code };
  }
}

export type ReconcileSummary = { ok: boolean; error: string | null; installations: number; failed: number };

let current: Promise<ReconcileSummary> | null = null;
let next: Promise<ReconcileSummary> | null = null;

/**
 * The full reconciliation: the App's installations (App JWT), then the repositories of each active, trusted installation. Idempotent and safe to
 * run from several places. A call made while one is running in this process waits for it and then for ONE fresh run, shared by everyone who asked meanwhile:
 * the running one may have read GitHub before the change the caller was told about, so its result proves nothing to that caller.
 */
export function runReconciliation(deps: ReconcileDeps): Promise<ReconcileSummary> {
  if (!current) {
    current = reconcileAll(deps).finally(() => {
      current = null;
    });
    return current;
  }
  next ??= current
    .catch(() => undefined)
    .then(() => {
      next = null;
      return runReconciliation(deps);
    });
  return next;
}

async function reconcileAll(deps: ReconcileDeps): Promise<ReconcileSummary> {
  const account = await allowedAccountLogin();
  if (!account) return { ok: false, error: "account_not_chosen", installations: 0, failed: 0 };
  const now = nowOf(deps);
  let listed: InstallationInfo[];
  try {
    listed = await listAppInstallations(await createAppJwt(deps.creds, now.getTime()), { fetch: deps.fetch });
  } catch (e) {
    const code = errorCode(e);
    await prisma.prismInstallation.updateMany({ where: { status: { not: "uninstalled" } }, data: { lastCheckedAt: now, lastErrorCode: code } });
    return { ok: false, error: code, installations: 0, failed: 0 };
  }
  const trusted = listed.filter((i) => i.accountLogin.toLowerCase() === account);
  const rows: InstallationRow[] = [];
  for (const info of trusted) {
    const row = await upsertInstallation(info);
    if (row.status === "active") rows.push({ id: row.id, githubId: row.githubId });
  }
  // An installation we hold that GitHub no longer lists for the trusted account is gone.
  const known = new Set(trusted.map((i) => i.githubId));
  for (const local of await prisma.prismInstallation.findMany({ where: { status: { not: "uninstalled" } }, select: { id: true, githubId: true } })) {
    if (!known.has(String(local.githubId))) await markInstallationDeleted(local, null);
  }
  let failed = 0;
  for (const row of rows) if (!(await reconcileOne(row, deps)).ok) failed++;
  return { ok: failed === 0, error: failed ? "reconcile_failed" : null, installations: rows.length, failed };
}

/** Reconcile using the saved (or deployment) credentials. Returns `not_configured` (and does nothing) when they are missing or unusable. */
export async function runReconciliationFromEnv(fetchImpl?: FetchLike): Promise<ReconcileSummary> {
  const c = await loadAppCredentials();
  if (!c.ok) return { ok: false, error: c.problem, installations: 0, failed: 0 };
  return runReconciliation({ creds: c.creds, fetch: fetchImpl });
}

export type HealthSnapshot = {
  state: HealthState;
  reasons: string[];
  enabled: boolean;
  config: Awaited<ReturnType<typeof loadConfigStatus>>;
  accountLogin: string;
  installations: {
    id: number;
    githubId: string;
    accountLogin: string;
    accountType: string;
    status: string;
    repositorySelection: string;
    permissions: Record<string, string>;
    permissionDrift: string[];
    permissionSet: "A" | "B" | null;
    lastCheckedAt: string | null;
    lastOkAt: string | null;
    lastErrorCode: string | null;
  }[];
  repositories: Record<"discovered" | "onboarded" | "disabled" | "removed", number>;
  /** Pull request synchronisation: the switch, what each onboarded repository has reached, and the dirty-PR queue. */
  sync: { enabled: boolean; repositories: RepoSyncStatus[]; queue: QueueStats };
  inbox: { received: number; processing: number; failed: number; oldestPendingSeconds: number | null; lastReceivedAt: string | null };
};

/** Everything the health page shows, from the database only (no GitHub call, so it is cheap and always available). */
export async function healthSnapshot(now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<HealthSnapshot> {
  const [account, enabledRaw, syncRaw, sync, installs, repoCounts, inbox] = await Promise.all([
    allowedAccountLogin(),
    getSetting<unknown>(PRISM_ENABLED_KEY).catch(() => false),
    getSetting<unknown>(PRISM_SYNC_ENABLED_KEY).catch(() => false),
    syncStatus(now),
    prisma.prismInstallation.findMany({ where: { status: { not: "uninstalled" } }, orderBy: { id: "asc" } }),
    prisma.prismRepository.groupBy({ by: ["status"], _count: { _all: true } }),
    inboxStats(now),
  ]);
  const config = await loadConfigStatus(env);
  const mapped = installs.map((i) => {
    const permissions = parsePermissions(i.permissions);
    return {
      id: i.id,
      githubId: String(i.githubId),
      accountLogin: i.accountLogin,
      accountType: i.accountType,
      status: i.status,
      repositorySelection: i.repositorySelection,
      permissions,
      permissionDrift: permissionVerdict(permissions).drift,
      permissionSet: permissionVerdict(permissions).matches,
      lastCheckedAt: i.lastCheckedAt?.toISOString() ?? null,
      lastOkAt: i.lastOkAt?.toISOString() ?? null,
      lastErrorCode: i.lastErrorCode,
    };
  });
  const verdict = judgeHealth({
    credentialsOk: config.appId && config.privateKey,
    webhookSecretOk: config.webhookSecret,
    accountChosen: account !== "",
    installations: installs.map((i, n) => ({ status: i.status, lastErrorCode: i.lastErrorCode, lastOkAt: i.lastOkAt, drift: mapped[n].permissionDrift, permissionSet: mapped[n].permissionSet })),
    syncEnabled: syncRaw === true,
    sync: { repositories: sync.repositories, deadLetters: sync.queue.dead },
    inbox: { failed: inbox.failed, oldestPendingSeconds: inbox.oldestPendingSeconds },
    now,
  });
  const counts = { discovered: 0, onboarded: 0, disabled: 0, removed: 0 };
  for (const c of repoCounts) if (c.status in counts) counts[c.status as keyof typeof counts] = c._count._all;
  return {
    ...verdict,
    enabled: enabledRaw === true,
    config,
    accountLogin: account,
    installations: mapped,
    repositories: counts,
    sync: { enabled: syncRaw === true, ...sync },
    inbox: { received: inbox.received, processing: inbox.processing, failed: inbox.failed, oldestPendingSeconds: inbox.oldestPendingSeconds, lastReceivedAt: inbox.lastReceivedAt?.toISOString() ?? null },
  };
}
