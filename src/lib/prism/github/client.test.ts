import { describe, expect, it, vi } from "vitest";
import { listAppInstallations, listInstallationRepositories, parseInstallation, parseRepository } from "./client";

const repo = (id: number) => ({ id, full_name: `allofresh/r${id}`, private: true, archived: false, default_branch: "main", extra: "ignored" });
const page = (items: unknown[]) => new Response(JSON.stringify({ total_count: items.length, repositories: items }), { status: 200 });
const noSleep = async () => undefined;

describe("parseRepository", () => {
  it("keeps the few fields PRISM uses and rejects anything malformed", () => {
    expect(parseRepository(repo(7))).toEqual({ githubId: "7", fullName: "allofresh/r7", isPrivate: true, isArchived: false, defaultBranch: "main" });
    for (const bad of [null, {}, { id: "7", full_name: "a/b" }, { id: 1, full_name: "no-slash" }, { id: 1, full_name: "a/b/c" }, { id: 1, full_name: "../x/y z" }, { id: -3, full_name: "a/b" }]) {
      expect(parseRepository(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("treats a repository with no explicit private flag as private (default deny on visibility)", () => {
    expect(parseRepository({ id: 1, full_name: "a/b" })?.isPrivate).toBe(true);
  });
});

describe("parseInstallation", () => {
  it("reads the account, suspension, selection and permissions", () => {
    expect(parseInstallation({ id: 9, account: { login: "allofresh", type: "Organization" }, suspended_at: null, repository_selection: "selected", permissions: { metadata: "read", x: 1 } })).toEqual({
      githubId: "9", accountLogin: "allofresh", accountType: "Organization", suspended: false, repositorySelection: "selected", permissions: { metadata: "read" },
    });
    expect(parseInstallation({ id: 9, account: { login: "u", type: "User" }, suspended_at: "2026-01-01T00:00:00Z" })?.suspended).toBe(true);
    expect(parseInstallation({ id: "9", account: { login: "u" } })).toBeNull();
    expect(parseInstallation({ id: 9, account: null })).toBeNull();
  });
});

describe("listInstallationRepositories", () => {
  it("authenticates with the installation token, only on the fixed host, GET only, and reports a complete listing", async () => {
    const f = vi.fn(async () => page([repo(1), repo(2)]));
    const r = await listInstallationRepositories("ghs_tok", { fetch: f as never, sleep: noSleep });
    expect(r.complete).toBe(true);
    expect(r.repositories.map((x) => x.githubId)).toEqual(["1", "2"]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/installation/repositories?per_page=100&page=1");
    expect(init.method ?? "GET").toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghs_tok");
  });
  it("pages through full pages and stops at the first short one", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo(i + 1));
    const f = vi.fn(async (u: string) => (u.endsWith("page=1") ? page(full) : page([repo(500)])));
    const r = await listInstallationRepositories("t", { fetch: f as never, sleep: noSleep });
    expect(f).toHaveBeenCalledTimes(2);
    expect(r.repositories).toHaveLength(101);
    expect(r.complete).toBe(true);
  });
  it("reports an INCOMPLETE listing when the page cap is hit, so the caller never treats a missing repository as removed", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo(i + 1));
    const f = vi.fn(async () => page(full));
    const r = await listInstallationRepositories("t", { fetch: f as never, sleep: noSleep });
    expect(f).toHaveBeenCalledTimes(20);
    expect(r.complete).toBe(false);
  });
  it("maps GitHub failures to PRISM errors: definitive answers and 'later' stay distinct", async () => {
    const run = (status: number, headers: Record<string, string> = {}) =>
      listInstallationRepositories("t", { fetch: (async () => new Response("{}", { status, headers })) as never, sleep: noSleep }).catch((e) => e);
    expect((await run(401)).kind).toBe("unauthorized");
    expect((await run(403)).kind).toBe("forbidden");
    expect((await run(404)).kind).toBe("not_found");
    expect((await run(429, { "retry-after": "5000" })).kind).toBe("rate_limited");
  });
  it("rejects a response that is not the expected shape", async () => {
    const e = await listInstallationRepositories("t", { fetch: (async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 })) as never, sleep: noSleep }).catch((x) => x);
    expect(e.kind).toBe("rejected");
  });
});

describe("listAppInstallations", () => {
  it("lists installations with the App JWT on the fixed host", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify([{ id: 3, account: { login: "allofresh", type: "Organization" }, repository_selection: "selected", permissions: { metadata: "read" } }]), { status: 200 }));
    const r = await listAppInstallations("app.jwt.value", { fetch: f as never, sleep: noSleep });
    expect(r.map((i) => i.githubId)).toEqual(["3"]);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://api.github.com/app/installations?per_page=100&page=1");
  });
});
