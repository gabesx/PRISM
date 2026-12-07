import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ACCEPTED_EVENTS, isPullRequestEvent, type AcceptedEvent } from "./constants";

// Webhook verification and minimisation. Pure: no database, no network, no logging.

/** `X-Hub-Signature-256: sha256=<64 hex>` computed over the RAW body with the webhook secret. Any of `secrets` may match (rotation window). */
export function verifySignature(rawBody: Buffer, header: string | null, secrets: readonly string[]): boolean {
  if (!header || secrets.length === 0 || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const given = Buffer.from(header.slice(7), "hex");
  let ok = false;
  // Every secret is compared (no early exit), and every comparison is constant-time on equal-length digests.
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    if (timingSafeEqual(given, expected)) ok = true;
  }
  return ok;
}

export const sha256Hex = (body: Buffer): string => createHash("sha256").update(body).digest("hex");

export const isAcceptedEvent = (e: string | null): e is AcceptedEvent => e !== null && (ACCEPTED_EVENTS as readonly string[]).includes(e);

export type MinimalInstallation = { id: string; accountLogin: string; accountType: "User" | "Organization"; repositorySelection: "selected" | "all" | null };

/**
 * What is kept of a delivery: only what the handlers act on, which is the installation (id, account, selection). Never the sender, the organisation
 * profile, URLs, node ids, avatars, emails or the raw body, and not even repository names: the handlers re-read the repository list from GitHub, so
 * the payload's lists are reduced to how many repositories it named. Returns null for a payload that is not shaped as expected.
 */
export type MinimalPayload = {
  installation: MinimalInstallation | null;
  repositoryCounts: { listed: number; added: number; removed: number };
  /** Pull request events only: which repository, which pull requests and/or which head commit changed. A hint to re-read GitHub, never content. */
  repository?: { id: string } | null;
  pullRequestNumbers?: number[];
  headSha?: string | null;
};

/** `"ignore"`: a signed, well-formed event that carries nothing to act on (a comment on a plain issue, a check on no pull request). */
export type Minimised = { action: string | null; payload: MinimalPayload } | "ignore" | null;

const HEAD_SHA = /^[0-9a-f]{40,64}$/i;
const MAX_NUMBERS = 50;
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647 ? v : null);

function minimisePullRequestEvent(event: AcceptedEvent, p: Record<string, unknown>): Minimised {
  const repoId = positive((p.repository as { id?: unknown } | undefined)?.id);
  if (repoId === null) return null;
  const action = typeof p.action === "string" && p.action.length <= 60 ? p.action : null;
  const obj = (k: string) => (p[k] && typeof p[k] === "object" ? (p[k] as Record<string, unknown>) : null);
  const numbers: number[] = [];
  let headSha: string | null = null;
  switch (event) {
    case "pull_request":
    case "pull_request_review":
    case "pull_request_review_comment":
    case "pull_request_review_thread": {
      const n = positive(obj("pull_request")?.number) ?? positive(p.number);
      if (n === null) return null;
      numbers.push(n);
      break;
    }
    case "issue_comment": {
      const issue = obj("issue");
      if (!issue) return null;
      if (!issue.pull_request) return "ignore"; // a comment on a plain issue
      const n = positive(issue.number);
      if (n === null) return null;
      numbers.push(n);
      break;
    }
    case "check_run":
    case "check_suite": {
      const o = obj(event);
      if (!o) return null;
      for (const pr of Array.isArray(o.pull_requests) ? o.pull_requests : []) {
        const n = positive((pr as { number?: unknown })?.number);
        if (n !== null && numbers.length < MAX_NUMBERS) numbers.push(n);
      }
      if (typeof o.head_sha === "string" && HEAD_SHA.test(o.head_sha)) headSha = o.head_sha.toLowerCase();
      break;
    }
    case "status":
      if (typeof p.sha === "string" && HEAD_SHA.test(p.sha)) headSha = p.sha.toLowerCase();
      break;
    default:
      return null;
  }
  if (numbers.length === 0 && headSha === null) return "ignore";
  return { action, payload: { installation: null, repositoryCounts: { ...NO_COUNTS }, repository: { id: String(repoId) }, pullRequestNumbers: [...new Set(numbers)], headSha } };
}

const NO_COUNTS = { listed: 0, added: 0, removed: 0 };

/** How many entries a payload list holds; null when the field is present but is not a list. Entries are counted, never read or kept. */
function count(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0;
  return Array.isArray(raw) ? raw.length : null;
}

function minInstallation(raw: unknown): MinimalInstallation | null {
  const i = raw as { id?: unknown; account?: { login?: unknown; type?: unknown } | null; repository_selection?: unknown } | null;
  if (!i || typeof i.id !== "number" || !Number.isSafeInteger(i.id) || i.id <= 0) return null;
  const login = i.account?.login;
  if (typeof login !== "string" || login.length === 0 || login.length > 100) return null;
  return {
    id: String(i.id),
    accountLogin: login,
    accountType: i.account?.type === "User" ? "User" : "Organization",
    repositorySelection: i.repository_selection === "all" ? "all" : i.repository_selection === "selected" ? "selected" : null,
  };
}

export function minimise(event: AcceptedEvent, payload: unknown): Minimised {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  if (isPullRequestEvent(event)) return minimisePullRequestEvent(event, p);
  const action = typeof p.action === "string" && p.action.length <= 60 ? p.action : null;
  if (event === "ping") return { action: null, payload: { installation: null, repositoryCounts: { ...NO_COUNTS } } };
  const installation = minInstallation(p.installation);
  if (!installation) return null;
  const listed = count(p.repositories);
  const added = count(p.repositories_added);
  const removed = count(p.repositories_removed);
  if (listed === null || added === null || removed === null) return null;
  return { action, payload: { installation, repositoryCounts: { listed, added, removed } } };
}
