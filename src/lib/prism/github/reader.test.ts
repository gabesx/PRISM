import { describe, expect, it, vi } from "vitest";
import { LIST_QUERY, ONE_QUERY } from "./pulls";
import type { PrismGithubError } from "./errors";
import { assertQueryOnly, PrismReader } from "./reader";

const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as PrismGithubError;

const noSleep = async () => undefined;
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("assertQueryOnly", () => {
  it("accepts the queries PRISM actually sends", () => {
    expect(() => assertQueryOnly(LIST_QUERY)).not.toThrow();
    expect(() => assertQueryOnly(ONE_QUERY)).not.toThrow();
    expect(() => assertQueryOnly("{ viewer { login } }")).not.toThrow();
  });
  it("refuses a mutation in every disguise that matters: any case, whitespace, after a query, inside a fragment, with comments around it", () => {
    for (const q of [
      "mutation { addComment(input: {}) { clientMutationId } }",
      "MUTATION M { x }",
      "  \n\t mutation\nX { x }",
      "query Q { a } mutation M { b }",
      "query Q { a }\n# harmless\nmutation M { b }",
      "fragment F on PullRequest { id } mutation M { addStar(input: {}) { clientMutationId } }",
      "subscription S { x }",
      "query Q { a } SUBSCRIPTION S { b }",
    ]) {
      expect(() => assertQueryOnly(q), q).toThrow();
    }
  });
  it("is not fooled by the words inside a comment or a string, and does not accept text that is not a query at all", () => {
    expect(() => assertQueryOnly('query Q { search(query: "mutation subscription") { issueCount } } # mutation')).not.toThrow();
    expect(() => assertQueryOnly("hello")).toThrow();
    expect(() => assertQueryOnly("")).toThrow();
    expect(() => assertQueryOnly("fragment F on PullRequest { id }")).toThrow();
  });
});

describe("PrismReader", () => {
  it("refuses a mutation BEFORE any request is made", async () => {
    const f = vi.fn();
    const r = new PrismReader("tok", { fetch: f as never, sleep: noSleep });
    await expect(r.graphql("mutation { x }", {})).rejects.toMatchObject({ kind: "rejected" });
    expect(f).not.toHaveBeenCalled();
  });
  it("sends a query as a POST to the fixed GraphQL endpoint with the bearer token, and nothing else is ever sent to another host", async () => {
    const f = vi.fn(async () => ok({ data: { ok: true } }));
    const r = new PrismReader("tok-1", { fetch: f as never, sleep: noSleep });
    expect(await r.graphql<{ ok: boolean }>("query Q { ok }", {})).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/graphql");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
    expect(JSON.parse(String(init.body)).query).toBe("query Q { ok }");
  });
  it("only GETs paths under /repos/", async () => {
    const f = vi.fn(async () => ok([]));
    const r = new PrismReader("tok", { fetch: f as never, sleep: noSleep });
    await expect(r.rest("/user")).rejects.toMatchObject({ kind: "rejected" });
    await expect(r.rest("https://evil.example/repos/x")).rejects.toMatchObject({ kind: "rejected" });
    expect(f).not.toHaveBeenCalled();
    await r.rest("/repos/o/n/issues/1/comments?per_page=100&page=1");
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].method ?? "GET").toBe("GET");
  });
  it("reports a refused token (401), for both kinds of read, so its cached copy can be dropped; other failures do not", async () => {
    const refused = vi.fn();
    const make = (status: number) => new PrismReader("tok", { fetch: (async () => new Response("{}", { status })) as never, sleep: noSleep, onUnauthorized: refused });
    await expect(make(403).rest("/repos/o/n/pulls/1/comments")).rejects.toMatchObject({ kind: "forbidden" });
    expect(refused).not.toHaveBeenCalled();
    await expect(make(401).rest("/repos/o/n/pulls/1/comments")).rejects.toMatchObject({ kind: "unauthorized" });
    await expect(make(401).graphql("query Q { ok }", {})).rejects.toMatchObject({ kind: "unauthorized" });
    expect(refused).toHaveBeenCalledTimes(2);
  });
  it("counts every request and stops at its budget with a rate-limited error that carries no wait (so the caller resumes on the next tick)", async () => {
    const r = new PrismReader("tok", { fetch: (async () => ok([])) as never, sleep: noSleep, requestLimit: 2 });
    await r.rest("/repos/o/n/pulls/1/comments");
    await r.rest("/repos/o/n/pulls/2/comments");
    expect(r.requests).toBe(2);
    const e = await err(r.rest("/repos/o/n/pulls/3/comments"));
    expect(e.kind).toBe("rate_limited");
    expect(e.retryAfterSeconds).toBeNull();
  });
  it("turns a long rate-limit wait into a rate-limited error WITH the wait, and a forbidden answer into 'forbidden'", async () => {
    const limited = new PrismReader("tok", { fetch: (async () => new Response("{}", { status: 429, headers: { "retry-after": "3000" } })) as never, sleep: noSleep });
    const e = await err(limited.rest("/repos/o/n/pulls/1/comments"));
    expect(e.kind).toBe("rate_limited");
    expect(e.retryAfterSeconds).toBe(3000);
    const denied = new PrismReader("tok", { fetch: (async () => new Response("{}", { status: 403 })) as never, sleep: noSleep });
    expect((await err(denied.rest("/repos/o/n/pulls/1/comments"))).kind).toBe("forbidden");
  });
});
