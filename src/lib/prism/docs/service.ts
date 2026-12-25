import { PrismGithubError } from "../github/errors";
import { loadDocsAuthConfig, type UserAuthConfig } from "./credentials";
import { docsInstallation } from "./installation";
import { markNeedsReconnect, markOk, userToken } from "./connection";
import { getFileChange, getLastCommit, getRawFile, getRawFilePrefix, getRepository, isSafeRef, listBranches, listCommits, listUserRepositories, type LastCommit, searchMarkdown, type CodeHit, type FileChange, getTextFile, getTree, MAX_IMAGE_BYTES, type DocsRepository, type Deps, type RepoTree } from "./github";
import { embeddedImagePaths } from "./references";
import { imageSizeFromBytes, type ImageSize } from "./imageSize";
import { TtlCache } from "../cache";
import { crossIssues, inspectDocument, MAX_DOCS, pathSet, type LinkIssue, type SectionLink } from "./linkcheck";
import { fileKind, imageContentType, safeRepoPath, type FileKind } from "./paths";

// The one door GitHub Docs uses for every read: who is asking (their own token), which organisation and installation are allowed (server-side
// configuration), and how a GitHub failure is shown. Every route and the page go through `withDocs`, so no read can skip a check.

export type DocsFailure = { status: number; code: "not_configured" | "not_connected" | "reconnect" | "no_org_access" | "not_found" | "too_large" | "rate_limited" | "unavailable"; message: string; retryAfterSeconds?: number };
const fail = (status: number, code: DocsFailure["code"], message: string, retryAfterSeconds?: number): { ok: false; failure: DocsFailure } => ({ ok: false, failure: { status, code, message, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) } });

export type DocsScope = {
  org: string;
  installationId: string;
  cfg: UserAuthConfig;
  /** What PRISM last recorded: does the installation hold Contents: read? A hint only (it can lag an owner's approval by one reconciliation); GitHub decides every read. */
  contentsGranted: boolean;
};

/** The allowed organisation, its active installation and the saved credentials, or null when GitHub Docs is not set up. */
export async function docsScope(): Promise<DocsScope | null> {
  const cfg = await loadDocsAuthConfig();
  if (!cfg.ok) return null;
  const { org, installation } = await docsInstallation();
  return installation ? { org, installationId: installation.installationId, cfg: cfg.config, contentsGranted: installation.contentsGranted } : null;
}

function mapGithubError(e: unknown, where: "list" | "read"): DocsFailure {
  if (e instanceof PrismGithubError) {
    if (e.status === 413) return { status: 413, code: "too_large", message: "This file is too large to show here. Open it on GitHub instead." };
    if (e.kind === "unauthorized") return { status: 401, code: "reconnect", message: "Your GitHub connection has expired or was revoked. Reconnect GitHub." };
    if (e.kind === "rate_limited") return { status: 429, code: "rate_limited", message: "GitHub is rate limiting requests. Try again shortly.", ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}) };
    if (e.kind === "forbidden" || e.kind === "not_found") return where === "list" ? { status: 403, code: "no_org_access", message: "Your GitHub account cannot reach this organisation's installation." } : { status: 404, code: "not_found", message: "Not found." };
  }
  return { status: 502, code: "unavailable", message: "GitHub could not be reached. Try again shortly." };
}

export type DocsCtx = {
  token: string;
  scope: DocsScope;
  githubUserId: bigint;
  /** Repositories already proven readable in THIS `withDocs` call, so several reads of one repository check it once. Never outlives the call. */
  repositories?: Map<string, Promise<DocsRepository>>;
};

/**
 * Run `fn` with this person's token. A 401 from GitHub triggers one retry with a fresh token; if that is refused too the connection is marked
 * needs_reconnect (so the next request, and the page, say "reconnect" without calling GitHub), unless a newer token was stored meanwhile.
 */
export async function withDocs<T>(userId: number, where: "list" | "read", fn: (c: DocsCtx) => Promise<T>, opts: { fetch?: Deps["fetch"] } = {}): Promise<{ ok: true; value: T } | { ok: false; failure: DocsFailure }> {
  const scope = await docsScope();
  if (!scope) return fail(503, "not_configured", "GitHub Docs is not set up yet. An administrator must configure it.");
  const run = async (refused?: string) => {
    const t = await userToken(userId, scope.cfg, { refused, fetch: opts.fetch });
    if (!t.ok) return t;
    try {
      return { ok: true as const, value: await fn({ token: t.token, scope, githubUserId: t.githubUserId, repositories: new Map() }) };
    } catch (e) {
      return { ok: false as const, error: e, token: t.token };
    }
  };
  let r = await run();
  if ("error" in r && isUnauthorized(r.error)) r = await run(r.token);
  if (r.ok) {
    void markOk(userId).catch(() => undefined);
    return { ok: true, value: r.value };
  }
  if ("reason" in r) {
    if (r.reason === "not_connected") return fail(401, "not_connected", "Connect your GitHub account to read documents.");
    if (r.reason === "needs_reconnect") return fail(401, "reconnect", "Your GitHub connection has expired or was revoked. Reconnect GitHub.");
    return fail(502, "unavailable", "GitHub could not be reached. Try again shortly.");
  }
  const failure = mapGithubError(r.error, where);
  if (failure.code === "reconnect" && !(await markNeedsReconnect(userId, r.token))) return fail(502, "unavailable", "GitHub could not be reached. Try again shortly.");
  return { ok: false, failure };
}

const isUnauthorized = (e: unknown) => e instanceof PrismGithubError && e.kind === "unauthorized";

export type Read<T> = { ok: true; value: T } | { ok: false; failure: DocsFailure };
/** One of several reads inside a `withDocs` call: its failure is kept as a value, except a refused token, which must reach `withDocs` to be refreshed. */
export async function settle<T>(p: Promise<T>, where: "list" | "read" = "read"): Promise<Read<T>> {
  try {
    return { ok: true, value: await p };
  } catch (e) {
    if (isUnauthorized(e)) throw e;
    return { ok: false, failure: mapGithubError(e, where) };
  }
}

/** For the GitHub layer: whose token this is, so its answers are kept for, and only for, them. */
const own = (c: DocsCtx, deps: Deps): Deps => ({ person: c.githubUserId.toString(), ...deps });

/** The repositories of the organisation this person can read through the PRISM GitHub App. */
export const readRepositories = (c: DocsCtx, deps: Deps = {}) => listUserRepositories(c.token, c.scope.installationId, c.scope.org, own(c, deps));

/** The repository the person asked for, proven readable by them and inside the allowed organisation, on its default branch. */
function repositoryFor(c: DocsCtx, repoId: string, deps: Deps = {}): Promise<DocsRepository> {
  let p = c.repositories?.get(repoId);
  if (!p) {
    p = getRepository(c.token, repoId, c.scope.org, own(c, deps));
    c.repositories?.set(repoId, p);
  }
  return p;
}

/** The branch to read: the one asked for (`ref`, which GitHub then checks against this person's access) or the default branch. A malformed ref is not_found. */
function branchOf(repository: DocsRepository, ref: string | null | undefined): string {
  if (ref === null || ref === undefined || ref === "") return repository.defaultBranch;
  if (!isSafeRef(ref)) throw new PrismGithubError("not_found", 404);
  return ref;
}

export async function readTree(c: DocsCtx, repoId: string, ref?: string | null, deps: Deps = {}): Promise<{ repository: DocsRepository; branch: string; tree: RepoTree }> {
  const repository = await repositoryFor(c, repoId, deps);
  const branch = branchOf(repository, ref);
  return { repository, branch, tree: await getTree(c.token, repository.id, branch, own(c, deps)) };
}

export type LinkCheckResult = { issues: LinkIssue[]; checked: number; total: number; unreadable: number; /** GitHub cut the file list short, so "missing" files cannot be told apart and are not reported. */ truncated: boolean };

/** Read the repository's Markdown (the first MAX_DOCS, a few at a time) with this person's token and report relative links, images and heading links that lead nowhere. */
export async function checkRepositoryLinks(c: DocsCtx, repoId: string, ref?: string | null, deps: Deps = {}): Promise<LinkCheckResult> {
  const { repository, branch, tree } = await readTree(c, repoId, ref, deps);
  const paths = tree.truncated ? null : pathSet(tree.entries);
  const docs = tree.entries.filter((e) => e.openable && e.kind === "markdown").map((e) => e.path).sort();
  const todo = docs.slice(0, MAX_DOCS);
  const issues: LinkIssue[] = [];
  const sections: SectionLink[] = [];
  const headings = new Map<string, ReadonlySet<string>>();
  let unreadable = 0;
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < todo.length; i = next++) {
      try {
        const seen = inspectDocument(await getTextFile(c.token, repository.id, todo[i], branch, own(c, deps)), todo[i], paths);
        issues.push(...seen.issues);
        sections.push(...seen.sections);
        headings.set(todo[i], seen.headings);
      } catch (e) {
        if (e instanceof PrismGithubError && (e.kind === "unauthorized" || e.kind === "rate_limited")) throw e; // the whole check cannot go on
        unreadable++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
  issues.push(...crossIssues(sections, headings));
  issues.sort((a, b) => a.doc.localeCompare(b.doc) || (a.line ?? 0) - (b.line ?? 0));
  return { issues: issues.slice(0, 500), checked: todo.length - unreadable, total: docs.length, unreadable, truncated: tree.truncated };
}

/** Who last changed a file, and when (the newest commit that touched it on the branch). */
export async function readLastCommit(c: DocsCtx, repoId: string, path: string, ref?: string | null, deps: Deps = {}): Promise<LastCommit | null> {
  const repository = await repositoryFor(c, repoId, deps);
  return getLastCommit(c.token, repository.id, path, branchOf(repository, ref), own(c, deps));
}

const HISTORY_PAGE = 20;
/** The versions of a file: the commits that touched it, newest first. */
export async function readHistory(c: DocsCtx, repoId: string, path: string, ref: string | null, page: number, deps: Deps = {}): Promise<{ commits: LastCommit[]; more: boolean }> {
  const repository = await repositoryFor(c, repoId, deps);
  return listCommits(c.token, repository.id, path, branchOf(repository, ref), page, HISTORY_PAGE, own(c, deps));
}

/** What a commit changed in a file, compared with the version before it. */
export async function readChange(c: DocsCtx, repoId: string, path: string, sha: string, deps: Deps = {}): Promise<FileChange | null> {
  const repository = await repositoryFor(c, repoId, deps);
  return getFileChange(c.token, repository.id, path, sha, own(c, deps));
}

/** Full-text search of one repository's Markdown (default branch), with this person's own token. */
export async function readSearch(c: DocsCtx, repoId: string, term: string, deps: Deps = {}): Promise<{ repository: DocsRepository; hits: CodeHit[] }> {
  const repository = await repositoryFor(c, repoId, deps);
  return { repository, hits: await searchMarkdown(c.token, { repo: repository.fullName }, term, own(c, deps)) };
}

export type OrgHit = CodeHit & { repositoryId: string };
/** The same search over every repository of the organisation. Only repositories on this person's own list are returned: the others would not open. */
export async function readOrgSearch(c: DocsCtx, term: string, deps: Deps = {}): Promise<OrgHit[]> {
  const [{ repositories }, hits] = await Promise.all([readRepositories(c, deps), searchMarkdown(c.token, { org: c.scope.org }, term, own(c, deps))]);
  const ids = new Map(repositories.map((r) => [r.fullName.toLowerCase(), r.id]));
  return hits.flatMap((h) => {
    const repositoryId = ids.get(h.repoFullName.toLowerCase());
    return repositoryId ? [{ ...h, repositoryId }] : [];
  });
}

/** The branches this person can see for one repository, default first. */
export async function readBranches(c: DocsCtx, repoId: string, deps: Deps = {}): Promise<{ repository: DocsRepository; branches: string[]; complete: boolean }> {
  const repository = await repositoryFor(c, repoId, deps);
  const { branches, complete } = await listBranches(c.token, repository.id, own(c, deps));
  const rest = branches.filter((b) => b !== repository.defaultBranch).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return { repository, branches: [repository.defaultBranch, ...rest], complete };
}

export type DocsInputError = "bad_path" | "unsupported" | "not_image";

/** Only the file kinds GitHub Docs knows how to show, enforced here for every caller (route and page): anything else is refused before GitHub is asked. */
export function checkDocPath(path: unknown): { ok: true; path: string; kind: FileKind } | { ok: false; error: DocsInputError } {
  const p = safeRepoPath(path);
  if (!p) return { ok: false, error: "bad_path" };
  const kind = fileKind(p);
  return kind ? { ok: true, path: p, kind } : { ok: false, error: "unsupported" };
}

export async function readDocument(c: DocsCtx, repoId: string, path: string, ref?: string | null, deps: Deps = {}): Promise<{ repository: DocsRepository; branch: string; markdown: string }> {
  const repository = await repositoryFor(c, repoId, deps);
  const branch = branchOf(repository, ref);
  return { repository, branch, markdown: await getTextFile(c.token, repository.id, path, branch, own(c, deps)) };
}

/** A picture or PDF opened from the file list, as bytes. Only those kinds: text is read through readDocument. */
export async function readBinaryFile(c: DocsCtx, repoId: string, path: string, ref: string | null | undefined, maxBytes: number, deps: Deps = {}): Promise<{ bytes: Buffer; contentType: string; kind: "image" | "pdf" } | null> {
  const kind = fileKind(path);
  if (kind !== "image" && kind !== "pdf") return null;
  const repository = await repositoryFor(c, repoId, deps);
  const branch = branchOf(repository, ref);
  const contentType = kind === "pdf" ? "application/pdf" : imageContentType(path);
  if (!contentType) return null;
  return { bytes: await getRawFile(c.token, repository.id, path, branch, maxBytes, deps), contentType, kind };
}

/** An image is served only when the (authorised) document at `docPath` actually embeds it. */
export async function readEmbeddedImage(c: DocsCtx, repoId: string, docPath: string, imagePath: string, ref?: string | null, deps: Deps = {}): Promise<{ bytes: Buffer; contentType: string } | null> {
  const contentType = imageContentType(imagePath);
  if (!contentType) return null;
  const { repository, branch, markdown } = await readDocument(c, repoId, docPath, ref, deps);
  if (!embeddedImagePaths(markdown, docPath).has(imagePath)) return null;
  return { bytes: await getRawFile(c.token, repository.id, imagePath, branch, MAX_IMAGE_BYTES, deps), contentType };
}

// ---- Image sizes (PERF-01) ---------------------------------------------------------------------------------------------------------------------
// A document's pictures have no size until they arrive, so the text below them jumps. Reading the first bytes of each picture lets the page reserve
// the space. This runs only AFTER the person has been authorised for the repository and has read the document with their own token (the caller passes
// paths from the document and the repository's tree), and it asks only for what that token may read. Everything is bounded; anything that goes
// wrong simply leaves that picture without a size (no default, no guess).
const SIZE_MAX_IMAGES = 24; // pictures probed per document view
const SIZE_PROBE_BYTES = 262_144; // the header of any supported format is far smaller; JPEGs with big EXIF thumbnails need the most
const SIZE_PROBE_TIMEOUT_MS = 3_000; // per picture
const SIZE_TOTAL_BUDGET_MS = 3_500; // the page never waits longer than this for sizes
const SIZE_CONCURRENCY = 6;
// The size of a given file on a given branch, as read by one person (their GitHub user id starts the key, like in etagCache.ts). A wrong entry costs a shift, never a wrong picture: the browser uses the real size once the image loads.
const sizeCache = new TtlCache<ImageSize | null>({ ttlMs: 10 * 60_000, max: 2_000 });
export const resetImageSizeCache = () => sizeCache.clear();

/** Pixel sizes of the given repository images (paths already known to exist in the repository). Pictures whose size cannot be read are left out. */
export async function readImageSizes(c: DocsCtx, repoId: string, branch: string, paths: Iterable<string>, deps: Deps = {}): Promise<Record<string, ImageSize>> {
  const out: Record<string, ImageSize> = {};
  const todo: string[] = [];
  for (const p of paths) {
    if (todo.length >= SIZE_MAX_IMAGES) break;
    const key = `${c.githubUserId}:${repoId}:${branch}:${p}`;
    const cached = sizeCache.get(key);
    if (cached !== undefined) {
      if (cached) out[p] = cached;
      continue;
    }
    if (imageContentType(p)) todo.push(p);
  }
  if (todo.length === 0) return out;
  const started = Date.now();
  let stop = false; // GitHub said no (token rejected, rate limit): no more requests for this view
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < todo.length && !stop && Date.now() - started < SIZE_TOTAL_BUDGET_MS; i = next++) {
      const p = todo[i];
      try {
        const bytes = await getRawFilePrefix(c.token, repoId, p, branch, SIZE_PROBE_BYTES, SIZE_PROBE_TIMEOUT_MS, deps);
        const size = imageSizeFromBytes(bytes, imageContentType(p) ?? "");
        sizeCache.set(`${c.githubUserId}:${repoId}:${branch}:${p}`, size);
        if (size) out[p] = size;
      } catch (e) {
        if (e instanceof PrismGithubError && (e.kind === "unauthorized" || e.kind === "rate_limited")) stop = true;
        // any other failure: this picture stays without a size, and is tried again next time (nothing is cached)
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: Math.min(SIZE_CONCURRENCY, todo.length) }, worker)), new Promise<void>((r) => setTimeout(r, SIZE_TOTAL_BUDGET_MS + 500))]);
  return out;
}
