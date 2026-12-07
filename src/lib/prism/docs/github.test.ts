import { describe, expect, it, vi } from "vitest";
import { PrismGithubError } from "../github/errors";
import { getRawFile, getRawFilePrefix, getRepository, getTextFile, getTree, listUserRepositories } from "./github";

const repo = (id: number, full: string, extra: Record<string, unknown> = {}) => ({ id, full_name: full, default_branch: "main", private: true, archived: false, ...extra });
const ok = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("listUserRepositories (GET /user/installations/{id}/repositories, with the user's token)", () => {
  it("uses the caller's token on the fixed host, GET only, and keeps only the allowed organisation", async () => {
    const f = vi.fn(async () => ok({ repositories: [repo(1, "AlloFresh/web"), repo(2, "other-org/leak"), repo(3, "allofresh/api"), { id: "x" }, repo(4, "allofresh-evil/x")] }));
    const r = await listUserRepositories("ghu_alice", "777", "allofresh", { fetch: f as never });
    expect(r.repositories.map((x) => x.fullName)).toEqual(["allofresh/api", "AlloFresh/web"]);
    expect(r.complete).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/user/installations/777/repositories?per_page=100&page=1");
    expect(init.method ?? "GET").toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghu_alice");
  });
  it("follows pagination across full pages and stops at the first short one", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo(i + 1, `allofresh/r${i}`));
    const f = vi.fn(async (u: string) => (u.endsWith("page=1") ? ok({ repositories: full }) : u.endsWith("page=2") ? ok({ repositories: full.map((r) => ({ ...r, id: r.id + 100, full_name: `${r.full_name}b` })) }) : ok({ repositories: [repo(999, "allofresh/last")] })));
    const r = await listUserRepositories("t", "1", "allofresh", { fetch: f as never });
    expect(f).toHaveBeenCalledTimes(3);
    expect(r.repositories).toHaveLength(201);
    expect(r.complete).toBe(true);
  });
  it("says INCOMPLETE when the page cap is hit", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo(i + 1, `allofresh/r${i}`));
    const r = await listUserRepositories("t", "1", "allofresh", { fetch: (async () => ok({ repositories: full })) as never });
    expect(r.complete).toBe(false);
  });
  it("refuses a non-numeric installation id before any request", async () => {
    const f = vi.fn();
    await expect(listUserRepositories("t", "../x", "allofresh", { fetch: f as never })).rejects.toBeInstanceOf(PrismGithubError);
    expect(f).not.toHaveBeenCalled();
  });
  it("classifies failures: revoked token, no installation access, rate limit", async () => {
    const run = (status: number, headers: Record<string, string> = {}) => listUserRepositories("t", "1", "o", { fetch: (async () => new Response("{}", { status, headers })) as never }).catch((e) => e);
    expect((await run(401)).kind).toBe("unauthorized");
    expect((await run(403)).kind).toBe("forbidden");
    expect((await run(404)).kind).toBe("not_found");
    expect((await run(403, { "x-ratelimit-remaining": "0" })).kind).toBe("rate_limited");
  });
});

describe("getRepository: the organisation boundary", () => {
  it("returns a repository of the allowed organisation by numeric id", async () => {
    const f = vi.fn(async () => ok(repo(42, "allofresh/web")));
    expect((await getRepository("t", "42", "AlloFresh", { fetch: f as never })).fullName).toBe("allofresh/web");
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://api.github.com/repositories/42");
  });
  it("a repository of another organisation looks exactly like a missing one, even though GitHub said yes", async () => {
    const e = await getRepository("t", "42", "allofresh", { fetch: (async () => ok(repo(42, "other-org/secret"))) as never }).catch((x) => x);
    expect(e).toBeInstanceOf(PrismGithubError);
    expect(e.kind).toBe("not_found");
  });
  it("a response for a different id than the one asked is refused, and a bad id never reaches a URL", async () => {
    expect((await getRepository("t", "42", "allofresh", { fetch: (async () => ok(repo(43, "allofresh/x"))) as never }).catch((x) => x)).kind).toBe("not_found");
    const f = vi.fn();
    for (const id of ["../x", "1/2", "0", "", "1e3"]) expect((await getRepository("t", id, "allofresh", { fetch: f as never }).catch((x) => x)).kind).toBe("not_found");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("getTree", () => {
  it("reads the default branch recursively and reports a truncated tree as truncated", async () => {
    const f = vi.fn(async () => ok({ tree: [{ path: "README.md", type: "blob", mode: "100644" }], truncated: true }));
    const t = await getTree("t", "42", "release/1.x", { fetch: f as never });
    expect(t).toMatchObject({ empty: false, truncated: true });
    expect(t.entries).toHaveLength(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://api.github.com/repositories/42/git/trees/release%2F1.x?recursive=1");
  });
  it("an empty repository (409) is an empty tree, not an error; other failures stay errors", async () => {
    expect(await getTree("t", "42", "main", { fetch: (async () => new Response("{}", { status: 409 })) as never })).toEqual({ entries: [], empty: true, truncated: false });
    expect((await getTree("t", "42", "main", { fetch: (async () => new Response("{}", { status: 404 })) as never }).catch((e) => e)).kind).toBe("not_found");
    expect((await getTree("t", "42", "main", { fetch: (async () => new Response("{}", { status: 401 })) as never }).catch((e) => e)).kind).toBe("unauthorized");
  });
});

describe("getTextFile", () => {
  it("reads a regular file, encoding each path segment", async () => {
    const f = vi.fn(async () => ok({ type: "file", encoding: "base64", size: 5, content: b64("# Hi\n") }));
    expect(await getTextFile("t", "42", "docs/a b#.md", "main", { fetch: f as never })).toBe("# Hi\n");
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://api.github.com/repositories/42/contents/docs/a%20b%23.md?ref=main");
  });
  it("a folder, a symlink or a submodule is not a document", async () => {
    for (const body of [[{ type: "file" }], { type: "symlink", target: "../../etc/passwd" }, { type: "submodule" }, { type: "dir" }]) {
      expect((await getTextFile("t", "42", "x.md", "main", { fetch: (async () => ok(body)) as never }).catch((e) => e)).kind).toBe("not_found");
    }
  });
  it("a file too large to read is refused rather than truncated", async () => {
    expect((await getTextFile("t", "42", "x.md", "main", { fetch: (async () => ok({ type: "file", encoding: "none", size: 2_000_000, content: "" })) as never }).catch((e) => e)).status).toBe(413);
  });
});

describe("getRawFile", () => {
  const raw = (bytes: Uint8Array, headers: Record<string, string> = {}) => new Response(bytes as unknown as BodyInit, { status: 200, headers: { "content-type": "application/vnd.github.raw", ...headers } });
  it("returns the bytes, and asks for the raw media type", async () => {
    const f = vi.fn(async () => raw(new Uint8Array([1, 2, 3])));
    expect([...(await getRawFile("t", "42", "img/a.png", "main", 100, { fetch: f as never }))]).toEqual([1, 2, 3]);
    expect(((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>).Accept).toBe("application/vnd.github.raw+json");
  });
  it("refuses a folder listing, and anything over the size cap (declared or streamed)", async () => {
    expect((await getRawFile("t", "42", "d", "main", 100, { fetch: (async () => ok([{ name: "x" }])) as never }).catch((e) => e)).kind).toBe("not_found");
    expect((await getRawFile("t", "42", "a.png", "main", 4, { fetch: (async () => raw(new Uint8Array(10), { "content-length": "10" })) as never }).catch((e) => e)).status).toBe(413);
    expect((await getRawFile("t", "42", "a.png", "main", 4, { fetch: (async () => raw(new Uint8Array(10))) as never }).catch((e) => e)).status).toBe(413);
  });
});

import { cleanSearchTerm } from "./github";
describe("cleanSearchTerm", () => {
  it("keeps plain words and strips quotes, backslashes and control characters", () => {
    expect(cleanSearchTerm("  hello   world ")).toBe("hello world");
    expect(cleanSearchTerm('a" repo:x/y "b')).toBe("a repo:x/y b");
    expect(cleanSearchTerm("a\\b\nc")).toBe("a b c");
  });
  it("refuses too short, too long or non-text input", () => {
    for (const v of ["", "a", " a ", "x".repeat(101), null, 5, undefined]) expect(cleanSearchTerm(v), String(v)).toBeNull();
  });
});

import { getLastCommit } from "./github";
describe("getLastCommit", () => {
  const reply = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  it("asks for the newest commit of one path on one branch and reads who and when", async () => {
    let url = "";
    const c = await getLastCommit("t", "42", "docs/a b.md", "feat/x", { fetch: (async (u: string) => { url = u; return (await reply([{ sha: "ABCDEF1234", commit: { message: "Fix it\n\nlong", author: { name: "Ayu", date: "2026-12-01T10:00:00Z" } }, author: { login: "ayu-dev" } }])()); }) as never });
    expect(url).toContain("/repositories/42/commits?per_page=1&sha=feat%2Fx&path=docs%2Fa%20b.md");
    expect(c).toEqual({ sha: "abcdef1234", message: "Fix it", date: "2026-12-01T10:00:00Z", authorName: "Ayu", authorLogin: "ayu-dev" });
  });
  it("is null when GitHub knows of no commit, and drops a login that is not a plausible one", async () => {
    expect(await getLastCommit("t", "42", "a.md", "main", { fetch: reply([]) as never })).toBeNull();
    const c = await getLastCommit("t", "42", "a.md", "main", { fetch: reply([{ sha: "abcdef1", commit: { message: "m", author: { name: "N", date: "nonsense" } }, author: { login: "bad login!" } }]) as never });
    expect(c).toMatchObject({ authorLogin: null, date: null, authorName: "N" });
  });
});

describe("getRawFilePrefix", () => {
  const stream = (chunks: number[][], onCancel?: () => void) => new Response(new ReadableStream({ start(c) { for (const k of chunks) c.enqueue(Uint8Array.from(k)); c.close(); }, cancel: onCancel }), { status: 200, headers: { "content-type": "application/vnd.github.raw+json" } });
  it("returns only the first bytes and drops the connection, even when the file is far longer (no error)", async () => {
    let cancelled = false;
    const f = vi.fn(async () => stream([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]], () => { cancelled = true; }));
    const out = await getRawFilePrefix("ghu_t", "42", "img/a b.png", "main", 6, 1000, { fetch: f as never });
    expect([...out]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(cancelled).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repositories/42/contents/img/a%20b.png?ref=main");
    expect(init.method ?? "GET").toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghu_t");
  });
  it("returns a short file whole, treats a folder as not found, and passes GitHub's failures on", async () => {
    expect([...(await getRawFilePrefix("t", "42", "a.png", "main", 100, 1000, { fetch: (async () => stream([[7, 8]])) as never }))]).toEqual([7, 8]);
    expect((await getRawFilePrefix("t", "42", "d", "main", 100, 1000, { fetch: (async () => ok([{ name: "x" }])) as never }).catch((e) => e)).kind).toBe("not_found");
    expect((await getRawFilePrefix("t", "42", "a.png", "main", 100, 1000, { fetch: (async () => new Response("{}", { status: 401 })) as never }).catch((e) => e)).kind).toBe("unauthorized");
  });
});
