import { BudgetExhausted, GithubClient, GithubHttpError, RateLimitPause, type FetchLike } from "@/lib/delivery/ingest/githubClient";
import { GITHUB_API_URL, MAX_REPOSITORY_PAGES } from "../constants";
import { classifyFailure, PrismGithubError } from "./errors";

// Read-only GitHub requests for PRISM. The Delivery ingest client supplies the request machinery (timeouts, retry with backoff on 5xx and on
// rate limits, a request budget, no sleeping past a bound); PRISM adds the fixed host and its own failure classification. Every path built here
// takes only numeric ids or constants, never text from a request. GET only: this module cannot write to GitHub.

export type ClientDeps = { fetch?: FetchLike; sleep?: (ms: number) => Promise<void> };

export function client(token: string, deps: ClientDeps = {}, requestLimit = 60): GithubClient {
  return new GithubClient({ creds: { apiUrl: GITHUB_API_URL, org: "", token }, fetch: deps.fetch, sleep: deps.sleep, maxWaitMs: 15_000, requestLimit });
}

/** Translate the ingest client's failures into PrismGithubError. A budget stop reads as rate_limited ("later"). */
export async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof PrismGithubError) throw e;
    if (e instanceof RateLimitPause) throw new PrismGithubError("rate_limited", null, Math.ceil(e.waitMs / 1000));
    if (e instanceof BudgetExhausted) throw new PrismGithubError("rate_limited", null);
    if (e instanceof GithubHttpError) throw classifyFailure(e.status, { get: () => null });
    throw new PrismGithubError("network", null);
  }
}

export type InstallationInfo = {
  githubId: string;
  accountLogin: string;
  accountType: string;
  suspended: boolean;
  repositorySelection: "selected" | "all";
  permissions: Record<string, string>;
};

type RawInstallation = {
  id?: unknown;
  account?: { login?: unknown; type?: unknown } | null;
  suspended_at?: unknown;
  repository_selection?: unknown;
  permissions?: unknown;
};

export function parseInstallation(raw: RawInstallation): InstallationInfo | null {
  const id = typeof raw.id === "number" && Number.isSafeInteger(raw.id) && raw.id > 0 ? String(raw.id) : null;
  const login = typeof raw.account?.login === "string" ? raw.account.login : null;
  if (!id || !login || login.length > 100) return null;
  const perms: Record<string, string> = {};
  if (raw.permissions && typeof raw.permissions === "object") {
    for (const [k, v] of Object.entries(raw.permissions as Record<string, unknown>)) if (typeof v === "string") perms[k] = v;
  }
  return {
    githubId: id,
    accountLogin: login,
    accountType: raw.account?.type === "User" ? "User" : "Organization",
    suspended: typeof raw.suspended_at === "string",
    repositorySelection: raw.repository_selection === "all" ? "all" : "selected",
    permissions: perms,
  };
}

/** Installations of this App (authenticated with the App JWT). */
export async function listAppInstallations(jwt: string, deps: ClientDeps = {}): Promise<InstallationInfo[]> {
  return guard(async () => {
    const c = client(jwt, deps);
    const out: InstallationInfo[] = [];
    for (let page = 1; page <= 10; page++) {
      const { json } = await c.rest<RawInstallation[]>(`/app/installations?per_page=100&page=${page}`);
      if (!Array.isArray(json)) throw new PrismGithubError("rejected", 200);
      for (const raw of json) {
        const i = parseInstallation(raw);
        if (i) out.push(i);
      }
      if (json.length < 100) break;
    }
    return out;
  });
}

export type RepositoryInfo = { githubId: string; fullName: string; isPrivate: boolean; isArchived: boolean; defaultBranch: string | null };

export function parseRepository(raw: unknown): RepositoryInfo | null {
  const r = raw as { id?: unknown; full_name?: unknown; private?: unknown; archived?: unknown; default_branch?: unknown } | null;
  if (!r || typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id <= 0) return null;
  if (typeof r.full_name !== "string" || r.full_name.length === 0 || r.full_name.length > 200 || !/^[\w.-]+\/[\w.-]+$/.test(r.full_name)) return null;
  return {
    githubId: String(r.id),
    fullName: r.full_name,
    isPrivate: r.private !== false,
    isArchived: r.archived === true,
    defaultBranch: typeof r.default_branch === "string" ? r.default_branch.slice(0, 200) : null,
  };
}

/**
 * The repositories the installation can reach (installation token). `complete` is false when the list was cut short by the page cap: the caller
 * must then not treat a missing repository as removed.
 */
export async function listInstallationRepositories(token: string, deps: ClientDeps = {}): Promise<{ repositories: RepositoryInfo[]; complete: boolean }> {
  return guard(async () => {
    const c = client(token, deps);
    const repositories: RepositoryInfo[] = [];
    let complete = false;
    for (let page = 1; page <= MAX_REPOSITORY_PAGES; page++) {
      const { json } = await c.rest<{ repositories?: unknown[] }>(`/installation/repositories?per_page=100&page=${page}`);
      const items = Array.isArray(json?.repositories) ? json.repositories : null;
      if (!items) throw new PrismGithubError("rejected", 200);
      for (const raw of items) {
        const r = parseRepository(raw);
        if (r) repositories.push(r);
      }
      if (items.length < 100) {
        complete = true;
        break;
      }
    }
    return { repositories, complete };
  });
}
