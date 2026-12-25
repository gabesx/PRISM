import { GITHUB_API_URL, GITHUB_ID } from "../constants";
import { currentGeneration, held, hold } from "./etagCache";
import { classifyFailure, PrismGithubError } from "../github/errors";
import { fileKind, parseTreeEntries, safeRepoPath, type TreeEntry } from "./paths";
import type { FetchLike } from "./userAuth";

// Read-only GitHub calls made WITH A PERSON'S OWN user token. GET only (fetch's default; no method is ever set here), fixed host, numeric repository ids in the path (an owner or name from a
// client never reaches a URL). GitHub itself decides what the person can read; PRISM adds the organisation boundary on top and never widens it.

const TIMEOUT_MS = 20_000;
const MAX_REPO_PAGES = 20;
const MAX_DOC_BYTES = 1_000_000;
export const MAX_IMAGE_BYTES = 5_000_000;

export type Deps = { fetch?: FetchLike; /** The GitHub user id the token belongs to: lets JSON answers be asked for again conditionally (etagCache.ts). */ person?: string };
const JSON_TYPE = "application/vnd.github+json";
const headers = (token: string, accept: string) => ({ Authorization: `Bearer ${token}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28" });

async function get(path: string, token: string, deps: Deps, accept = JSON_TYPE, timeoutMs = TIMEOUT_MS, etag?: string): Promise<Response> {
  const f = deps.fetch ?? ((u, i) => fetch(u, i));
  let res: Response;
  try {
    res = await f(`${GITHUB_API_URL}${path}`, { headers: { ...headers(token, accept), ...(etag ? { "If-None-Match": etag } : {}) }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch {
    throw new PrismGithubError("network", null);
  }
  if (!res.ok && !(etag && res.status === 304)) throw classifyFailure(res.status, res.headers);
  return res;
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
/** A JSON answer (null when it is not JSON). For a known person GitHub is asked "has this changed?", and only its "no" (304) releases the copy they were given before. */
async function getJson(path: string, token: string, deps: Deps): Promise<unknown> {
  const { person } = deps;
  const before = person ? held(person, JSON_TYPE, path) : undefined;
  const asked = currentGeneration();
  const res = await get(path, token, deps, JSON_TYPE, TIMEOUT_MS, before?.etag);
  if (before && res.status === 304) {
    hold(person!, JSON_TYPE, path, before, asked);
    return parsed(before.body);
  }
  const body = await res.text().catch(() => "");
  const etag = res.headers.get("etag");
  const value = parsed(body);
  if (person && etag && value !== null) hold(person, JSON_TYPE, path, { etag, body }, asked);
  return value;
}

export type DocsRepository = { id: string; fullName: string; defaultBranch: string; isPrivate: boolean; isArchived: boolean };

function parseRepo(raw: unknown): DocsRepository | null {
  const r = raw as { id?: unknown; full_name?: unknown; default_branch?: unknown; private?: unknown; archived?: unknown } | null;
  if (!r || typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id <= 0) return null;
  if (typeof r.full_name !== "string" || !/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(r.full_name)) return null;
  const branch = typeof r.default_branch === "string" && r.default_branch !== "" && r.default_branch.length <= 250 && !/[\u0000-\u001f\u007f\\]/.test(r.default_branch) ? r.default_branch : null;
  if (!branch) return null;
  return { id: String(r.id), fullName: r.full_name, defaultBranch: branch, isPrivate: r.private !== false, isArchived: r.archived === true };
}

const inOrg = (r: DocsRepository, org: string) => r.fullName.split("/")[0].toLowerCase() === org.toLowerCase();

/** GET /user/installations/{installation_id}/repositories: what THIS person can reach through THIS installation. Paginated; only the allowed organisation. */
export async function listUserRepositories(token: string, installationId: string, org: string, deps: Deps = {}): Promise<{ repositories: DocsRepository[]; complete: boolean }> {
  if (!GITHUB_ID.test(installationId)) throw new PrismGithubError("rejected", null);
  const out: DocsRepository[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const body = (await getJson(`/user/installations/${installationId}/repositories?per_page=100&page=${page}`, token, deps)) as { repositories?: unknown } | null;
    if (!body || !Array.isArray(body.repositories)) throw new PrismGithubError("rejected", 200);
    for (const raw of body.repositories) {
      const r = parseRepo(raw);
      if (r && inOrg(r, org)) out.push(r);
    }
    if (body.repositories.length < 100) return { repositories: dedupe(out), complete: true };
  }
  return { repositories: dedupe(out), complete: false };
}
const dedupe = (rs: DocsRepository[]) => [...new Map(rs.map((r) => [r.id, r])).values()].sort((a, b) => a.fullName.localeCompare(b.fullName, undefined, { sensitivity: "base" }));

/** One repository by id, with this person's token. A repository outside the allowed organisation is reported exactly like one that does not exist. */
export async function getRepository(token: string, repoId: string, org: string, deps: Deps = {}): Promise<DocsRepository> {
  if (!GITHUB_ID.test(repoId)) throw new PrismGithubError("not_found", 404);
  const r = parseRepo(await getJson(`/repositories/${repoId}`, token, deps));
  if (!r || r.id !== repoId || !inOrg(r, org)) throw new PrismGithubError("not_found", 404);
  return r;
}

const MAX_BRANCH_PAGES = 5;
/** A branch name worth sending to GitHub: bounded, no control characters or backslashes, no `..`. GitHub decides whether it exists and whether this person may read it. */
export const isSafeRef = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 250 && !/[\u0000-\u001f\u007f\\]/.test(v) && !v.includes("..");

/** The branch names of one repository (this person's token), at most MAX_BRANCH_PAGES x 100; `complete` is false when there are more. */
export async function listBranches(token: string, repoId: string, deps: Deps = {}): Promise<{ branches: string[]; complete: boolean }> {
  if (!GITHUB_ID.test(repoId)) throw new PrismGithubError("not_found", 404);
  const out: string[] = [];
  for (let page = 1; page <= MAX_BRANCH_PAGES; page++) {
    const body = (await getJson(`/repositories/${repoId}/branches?per_page=100&page=${page}`, token, deps)) as unknown;
    if (!Array.isArray(body)) throw new PrismGithubError("rejected", 200);
    for (const b of body) {
      const name = (b as { name?: unknown } | null)?.name;
      if (isSafeRef(name)) out.push(name);
    }
    if (body.length < 100) return { branches: out, complete: true };
  }
  return { branches: out, complete: false };
}

export type RepoTree = { entries: TreeEntry[]; empty: boolean; truncated: boolean };

/** The whole tree of the default branch. An empty repository is `empty`, not an error; a tree GitHub cut short is `truncated` (never presented as complete). */
export async function getTree(token: string, repoId: string, branch: string, deps: Deps = {}): Promise<RepoTree> {
  try {
    const body = (await getJson(`/repositories/${repoId}/git/trees/${encodeURIComponent(branch)}?recursive=1`, token, deps)) as { tree?: unknown; truncated?: unknown } | null;
    if (!body || !Array.isArray(body.tree)) throw new PrismGithubError("rejected", 200);
    return { entries: parseTreeEntries(body.tree), empty: false, truncated: body.truncated === true };
  } catch (e) {
    // GitHub answers 409 "Git Repository is empty" for a repository with no commits; 404 for a branch with no tree there.
    if (e instanceof PrismGithubError && e.status === null) throw e;
    if (e instanceof PrismGithubError && e.kind === "rejected" && (e.status === 409 || e.status === 422)) return { entries: [], empty: true, truncated: false };
    throw e;
  }
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new PrismGithubError("rejected", 413);
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new PrismGithubError("rejected", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** A file's raw bytes at the branch head. A folder (GitHub answers JSON) or a missing file is not_found. */
export async function getRawFile(token: string, repoId: string, path: string, branch: string, maxBytes: number, deps: Deps = {}): Promise<Buffer> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const res = await get(`/repositories/${repoId}/contents/${encoded}?ref=${encodeURIComponent(branch)}`, token, deps, "application/vnd.github.raw+json");
  // GitHub echoes the requested media type ("application/vnd.github.raw+json") for a file, so "json" alone does not mean a listing: a folder answers plain application/json.
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json") && !type.includes("vnd.github.raw")) throw new PrismGithubError("not_found", 404); // directory listing, symlink or submodule description
  return readCapped(res, maxBytes);
}

/**
 * The FIRST `maxBytes` of a file, then the connection is dropped: enough to read an image's size without downloading the picture. Same request as
 * getRawFile (same host, same token, GET), but a longer file is not an error, and the timeout is the caller's.
 */
export async function getRawFilePrefix(token: string, repoId: string, path: string, branch: string, maxBytes: number, timeoutMs: number, deps: Deps = {}): Promise<Buffer> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const res = await get(`/repositories/${repoId}/contents/${encoded}?ref=${encodeURIComponent(branch)}`, token, deps, "application/vnd.github.raw+json", timeoutMs);
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json") && !type.includes("vnd.github.raw")) throw new PrismGithubError("not_found", 404);
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

/** A Markdown file as text, via the JSON contents answer so that its TYPE is known: only a regular file is read (a symlink, folder or submodule is not_found). */
export async function getTextFile(token: string, repoId: string, path: string, branch: string, deps: Deps = {}): Promise<string> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const body = (await getJson(`/repositories/${repoId}/contents/${encoded}?ref=${encodeURIComponent(branch)}`, token, deps)) as { type?: unknown; encoding?: unknown; content?: unknown; size?: unknown } | null;
  if (!body || Array.isArray(body) || body.type !== "file") throw new PrismGithubError("not_found", 404);
  if (typeof body.size === "number" && body.size > MAX_DOC_BYTES) throw new PrismGithubError("rejected", 413);
  if (body.encoding !== "base64" || typeof body.content !== "string") throw new PrismGithubError("rejected", 413); // encoding "none": larger than the API inlines
  return Buffer.from(body.content, "base64").toString("utf8");
}

export type CodeHit = { repoFullName: string; path: string; fragments: string[] };

/** What a person may type into the search box: plain words only. No quotes, backslashes or control characters (so no GitHub search qualifier can be smuggled in), 2 to 100 characters. */
export function cleanSearchTerm(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/[\u0000-\u001f\u007f"\\]/g, " ").replace(/\s+/g, " ").trim();
  return t.length >= 2 && t.length <= 100 ? t : null;
}

/**
 * GitHub code search over ONE repository, or the whole organisation: default branches, Markdown only, with this person's token (so it only ever finds what
 * they can read). The term is sent as one quoted phrase, and the qualifier is built here from GitHub's own full name or the configured organisation, never
 * from client input.
 */
export async function searchMarkdown(token: string, where: { repo: string } | { org: string }, term: string, deps: Deps = {}): Promise<CodeHit[]> {
  if ("repo" in where ? !/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(where.repo) : !/^[A-Za-z0-9-]{1,39}$/.test(where.org)) throw new PrismGithubError("not_found", 404);
  const inside = (fullName: string) => ("repo" in where ? fullName.toLowerCase() === where.repo.toLowerCase() : fullName.split("/")[0].toLowerCase() === where.org.toLowerCase());
  const q = `"${term}" ${"repo" in where ? `repo:${where.repo}` : `org:${where.org}`} extension:md`;
  let res: Response;
  try {
    res = await get(`/search/code?q=${encodeURIComponent(q)}&per_page=20`, token, deps, "application/vnd.github.text-match+json");
  } catch (e) {
    if (e instanceof PrismGithubError && e.kind === "rejected" && e.status === 422) return []; // GitHub cannot search this repository (empty, or not indexed yet)
    throw e;
  }
  const body = (await res.json().catch(() => null)) as { items?: unknown } | null;
  if (!body || !Array.isArray(body.items)) throw new PrismGithubError("rejected", 200);
  const out: CodeHit[] = [];
  for (const raw of body.items as { path?: unknown; repository?: { full_name?: unknown }; text_matches?: { fragment?: unknown }[] }[]) {
    const path = safeRepoPath(raw?.path);
    if (!path || fileKind(path) !== "markdown") continue;
    if (typeof raw.repository?.full_name !== "string" || !inside(raw.repository.full_name)) continue;
    const fragments = (Array.isArray(raw.text_matches) ? raw.text_matches : []).map((m) => (typeof m?.fragment === "string" ? m.fragment.replace(/\s+/g, " ").trim().slice(0, 240) : "")).filter(Boolean).slice(0, 2);
    out.push({ repoFullName: raw.repository.full_name, path, fragments });
  }
  return out;
}

export type LastCommit = { sha: string; message: string; date: string | null; authorName: string | null; authorLogin: string | null };

function parseCommit(raw: unknown): LastCommit | null {
  const c = raw as { sha?: unknown; commit?: { message?: unknown; author?: { name?: unknown; date?: unknown } | null; committer?: { date?: unknown } | null }; author?: { login?: unknown } | null } | null | undefined;
  if (!c || typeof c.sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(c.sha)) return null;
  const date = typeof c.commit?.author?.date === "string" ? c.commit.author.date : typeof c.commit?.committer?.date === "string" ? c.commit.committer.date : null;
  const login = typeof c.author?.login === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/.test(c.author.login) ? c.author.login : null;
  return {
    sha: c.sha.toLowerCase(),
    message: typeof c.commit?.message === "string" ? c.commit.message.split("\n")[0].slice(0, 200) : "",
    date: date && Number.isFinite(Date.parse(date)) ? date : null,
    authorName: typeof c.commit?.author?.name === "string" ? c.commit.author.name.slice(0, 100) : null,
    authorLogin: login,
  };
}

/** The commits that touched `path` on `branch` (a branch or a commit), newest first, a page at a time. GitHub does not follow the file across a rename. */
export async function listCommits(token: string, repoId: string, path: string, branch: string, page: number, perPage: number, deps: Deps = {}): Promise<{ commits: LastCommit[]; more: boolean }> {
  if (!GITHUB_ID.test(repoId)) throw new PrismGithubError("not_found", 404);
  const body = await getJson(`/repositories/${repoId}/commits?per_page=${perPage}${page > 1 ? `&page=${page}` : ""}&sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`, token, deps);
  const raw = Array.isArray(body) ? body : [];
  return { commits: raw.map(parseCommit).filter((c) => c !== null), more: raw.length === perPage };
}

/** The newest commit that touched `path` on `branch`: who changed it last, and when. Null when GitHub knows of none. */
export async function getLastCommit(token: string, repoId: string, path: string, branch: string, deps: Deps = {}): Promise<LastCommit | null> {
  return (await listCommits(token, repoId, path, branch, 1, 1, deps)).commits[0] ?? null;
}

export const COMMIT_SHA = /^[0-9a-f]{40}$/;
export type FileChange = { status: string; previousPath: string | null; additions: number; deletions: number; /** Null when GitHub gives no text comparison (a picture, or too large). */ patch: string | null };
const MAX_CHANGE_PAGES = 5;

/** What one commit did to one file, compared with the version before it. Null when the commit does not list the file. */
export async function getFileChange(token: string, repoId: string, path: string, sha: string, deps: Deps = {}): Promise<FileChange | null> {
  if (!GITHUB_ID.test(repoId) || !COMMIT_SHA.test(sha)) throw new PrismGithubError("not_found", 404);
  const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
  for (let page = 1; page <= MAX_CHANGE_PAGES; page++) {
    const body = (await getJson(`/repositories/${repoId}/commits/${sha}?per_page=100&page=${page}`, token, deps)) as { files?: unknown } | null;
    const files = Array.isArray(body?.files) ? (body.files as { filename?: unknown; status?: unknown; previous_filename?: unknown; additions?: unknown; deletions?: unknown; patch?: unknown }[]) : [];
    const f = files.find((x) => x?.filename === path);
    if (f) return { status: typeof f.status === "string" ? f.status : "changed", previousPath: safeRepoPath(f.previous_filename), additions: count(f.additions), deletions: count(f.deletions), patch: typeof f.patch === "string" ? f.patch : null };
    if (files.length < 100) return null;
  }
  return null;
}
