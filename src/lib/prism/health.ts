import { APPROVED_PERMISSION_SETS, type PermissionSetName } from "./constants";

// Connection health, pure. The database and the GitHub calls live in installations.ts; this is the judgement on top of their results.

/** The permissions stored on an installation row (JSON, name -> level). Unreadable or missing = none held. */
export function parsePermissions(stored: string | null): Record<string, string> {
  try {
    const p: unknown = stored ? JSON.parse(stored) : null;
    return p && typeof p === "object" ? (p as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** What differs between the permissions GitHub reports and one expected set: extras, other levels, and missing ones, as "name:level". */
function diffAgainst(reported: Readonly<Record<string, string>>, expected: Readonly<Record<string, string>>): string[] {
  const drift: string[] = [];
  for (const [name, level] of Object.entries(reported)) if (expected[name] !== level) drift.push(`${name}:${level}`);
  for (const [name, level] of Object.entries(expected)) if (reported[name] === undefined) drift.push(`${name}:missing (expected ${level})`);
  return drift.sort();
}

export type PermissionVerdict = { matches: PermissionSetName | null; drift: string[]; /** The App also holds Contents: read (needed by GitHub Docs, which reads files with each person's own token). */ docs: boolean };

/** Permissions accepted on top of an approved set, at the read level only. */
const ACCEPTED_EXTRA_READS = ["contents", "artifact_metadata"] as const;

/**
 * An installation must hold EXACTLY one approved set: Phase A (metadata: read) or Phase B (+ pull_requests, checks, statuses: read). Anything else,
 * a write level, an extra scope, or a Phase B set with a permission missing, matches nothing and is reported as drift against the closest set.
 * Approving Phase B widens what is accepted by exactly those four read permissions and nothing more. Contents: read (GitHub Docs) and Artifact metadata: read
 * are the further read permissions that are accepted alongside either set; `docs` says whether Contents is held.
 */
export function permissionVerdict(reported: Readonly<Record<string, string>>): PermissionVerdict {
  // Read-only extras are recognised ON TOP of set A or B and change neither: PRISM's own installation tokens never ask for them (installationToken
  // down-scopes to the set's permissions). Contents: read is what GitHub Docs needs; Artifact metadata: read is accepted too (read-only, harmless).
  // Either at any other level, or any other extra, is drift.
  const docs = reported.contents === "read";
  const accepted = ACCEPTED_EXTRA_READS.filter((name) => reported[name] === "read");
  if (accepted.length > 0) {
    const rest = Object.fromEntries(Object.entries(reported).filter(([name]) => !accepted.includes(name as (typeof ACCEPTED_EXTRA_READS)[number])));
    return { ...permissionVerdict(rest), docs };
  }
  const results = (Object.keys(APPROVED_PERMISSION_SETS) as PermissionSetName[]).map((name) => ({ name, drift: diffAgainst(reported, APPROVED_PERMISSION_SETS[name]) }));
  const exact = results.find((r) => r.drift.length === 0);
  if (exact) return { matches: exact.name, drift: [], docs: false };
  const closest = [...results].sort((x, y) => x.drift.length - y.drift.length)[0];
  return { matches: null, drift: closest.drift, docs: false };
}

/** Permissions beyond (or short of) the closest approved set, as "name:level". Empty = exactly an approved set. */
export const permissionDrift = (reported: Readonly<Record<string, string>>): string[] => permissionVerdict(reported).drift;

export type HealthState = "not_configured" | "ok" | "degraded" | "error";

export type HealthInput = {
  credentialsOk: boolean;
  webhookSecretOk: boolean;
  accountChosen: boolean;
  installations: { status: string; lastErrorCode: string | null; lastOkAt: Date | null; drift: string[]; permissionSet?: PermissionSetName | null }[];
  /** Pull request sync is switched on: it needs the Phase B permissions. */
  syncEnabled?: boolean;
  /** Pull request sync of the onboarded repositories, and how many queued refreshes were given up on. Only judged while sync is on. */
  sync?: { repositories: { fullName: string; status: string; lastErrorCode: string | null; lastSuccessAt: string | null; pausedUntil: string | null }[]; deadLetters: number };
  inbox: { failed: number; oldestPendingSeconds: number | null };
  now: Date;
};

export const STALE_OK_MS = 3 * 3_600_000;
const STUCK_INBOX_SECONDS = 15 * 60;

/** One word and the reasons behind it (shown to the administrator; no secrets, only names and counts). */
export function judgeHealth(i: HealthInput): { state: HealthState; reasons: string[] } {
  const reasons: string[] = [];
  if (!i.credentialsOk || !i.webhookSecretOk || !i.accountChosen) {
    if (!i.credentialsOk) reasons.push("GitHub App id or private key is not set.");
    if (!i.webhookSecretOk) reasons.push("Webhook secret is not set.");
    if (!i.accountChosen) reasons.push("The GitHub account to trust has not been chosen.");
    return { state: "not_configured", reasons };
  }
  let error = false;
  if (i.installations.length === 0) reasons.push("No installation of the App was found for the chosen account.");
  for (const inst of i.installations) {
    if (inst.status !== "active") {
      reasons.push(`An installation is ${inst.status}.`);
      error = true;
    }
    if (inst.lastErrorCode) {
      reasons.push(`The last GitHub check failed: ${inst.lastErrorCode}.`);
      error = true;
    } else if (inst.status === "active" && (!inst.lastOkAt || i.now.getTime() - inst.lastOkAt.getTime() > STALE_OK_MS)) {
      reasons.push("The installation has not been checked successfully in the last 3 hours.");
    }
    if (inst.drift.length > 0) {
      reasons.push(`The installation holds permissions that are not an approved set (${inst.drift.join(", ")}).`);
      error = true;
    } else if (i.syncEnabled && inst.status === "active" && inst.permissionSet !== "B") {
      reasons.push("Pull request sync is on, but the installation does not hold the Phase B read permissions (pull_requests, checks, statuses).");
      error = true;
    }
  }
  if (i.syncEnabled && i.sync) {
    for (const r of i.sync.repositories) {
      if (r.status === "error") {
        if (r.lastErrorCode === "permissions_missing") continue; // said above, once, for the installation
        reasons.push(`${r.fullName}: the last pull request sync failed (${r.lastErrorCode ?? "error"}).`);
        error = true;
      } else if (r.pausedUntil) reasons.push(`${r.fullName}: pull request sync is paused by GitHub's rate limit.`);
      else if (r.lastSuccessAt && i.now.getTime() - Date.parse(r.lastSuccessAt) > STALE_OK_MS) reasons.push(`${r.fullName}: pull requests have not been synchronised in the last 3 hours.`);
    }
    if (i.sync.deadLetters > 0) reasons.push(`${i.sync.deadLetters} pull request refreshes were given up after repeated failures.`);
  }
  if (i.inbox.failed > 0) reasons.push(`${i.inbox.failed} webhook deliveries failed permanently.`);
  if (i.inbox.oldestPendingSeconds !== null && i.inbox.oldestPendingSeconds > STUCK_INBOX_SECONDS) reasons.push("Webhook deliveries are waiting to be processed for more than 15 minutes.");
  return { state: error ? "error" : reasons.length > 0 ? "degraded" : "ok", reasons };
}
