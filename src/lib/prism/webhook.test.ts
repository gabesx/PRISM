import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isAcceptedEvent, minimise as rawMinimise, sha256Hex, verifySignature } from "./webhook";

/** The Phase A tests only deal with events that produce a payload (or null for a malformed one). */
const minimise = (...a: Parameters<typeof rawMinimise>) => {
  const r = rawMinimise(...a);
  return r === "ignore" ? null : r;
};

const sign = (body: Buffer, secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const SECRET = "current-webhook-secret-123";
const OLD = "previous-webhook-secret-456";
const body = Buffer.from(JSON.stringify({ action: "added", n: 1 }));

describe("verifySignature", () => {
  it("accepts a correct signature over the raw body", () => {
    expect(verifySignature(body, sign(body, SECRET), [SECRET])).toBe(true);
  });
  it("accepts the previous secret during a rotation, and only the secrets it was given", () => {
    expect(verifySignature(body, sign(body, OLD), [SECRET, OLD])).toBe(true);
    expect(verifySignature(body, sign(body, OLD), [SECRET])).toBe(false);
  });
  it("refuses a wrong secret, a tampered body, and one changed byte", () => {
    expect(verifySignature(body, sign(body, "another-secret-value-999"), [SECRET])).toBe(false);
    expect(verifySignature(Buffer.from(body.toString() + " "), sign(body, SECRET), [SECRET])).toBe(false);
    const h = sign(body, SECRET);
    expect(verifySignature(body, h.slice(0, -1) + (h.endsWith("0") ? "1" : "0"), [SECRET])).toBe(false);
  });
  it("refuses a missing, malformed, wrong-length or wrong-algorithm header, and an empty secret list", () => {
    for (const h of [null, "", "sha256=", "sha256=zz", "sha1=" + "a".repeat(40), "sha256=" + "a".repeat(63), "SHA256=" + "a".repeat(64), sign(body, SECRET).toUpperCase()]) {
      expect(verifySignature(body, h, [SECRET]), String(h)).toBe(false);
    }
    expect(verifySignature(body, sign(body, SECRET), [])).toBe(false);
  });
  it("is computed over bytes, not re-serialised JSON (key order and whitespace matter)", () => {
    const a = Buffer.from('{"a":1,"b":2}');
    const b = Buffer.from('{"b":2,"a":1}');
    expect(verifySignature(b, sign(a, SECRET), [SECRET])).toBe(false);
  });
});

describe("isAcceptedEvent / sha256Hex", () => {
  it("accepts exactly the installation events and the eight pull request events, and nothing else", () => {
    for (const e of ["ping", "installation", "installation_repositories", "pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_review_thread", "issue_comment", "check_run", "check_suite", "status"]) expect(isAcceptedEvent(e), e).toBe(true);
    for (const e of ["push", "issues", "create", "delete", "repository", "member", "workflow_run", "", null]) expect(isAcceptedEvent(e as string | null), String(e)).toBe(false);
  });
  it("hashes the raw body", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("minimise", () => {
  it("counts a very large repository list without reading or storing it (no size cap that would drop a legitimate delivery)", () => {
    const big = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, full_name: `o/r${i}` }));
    const m = minimise("installation", { action: "created", installation: { id: 1, account: { login: "a", type: "Organization" } }, repositories: big });
    expect(m?.payload.repositoryCounts.listed).toBe(5000);
    expect(JSON.stringify(m).length).toBeLessThan(400);
  });
  const full = {
    action: "added",
    sender: { login: "someone", id: 9, email: "x@example.com", avatar_url: "https://a" },
    installation: { id: 77, node_id: "N", account: { login: "allofresh", type: "Organization", avatar_url: "https://b", id: 1 }, repository_selection: "selected", access_tokens_url: "https://t", permissions: { metadata: "read" } },
    repositories_added: [{ id: 5, node_id: "R", name: "wms", full_name: "allofresh/wms", private: true, html_url: "https://h" }],
    repositories_removed: [],
    organization: { login: "allofresh", description: "internal" },
  };
  it("keeps only the fields the handlers act on: the installation and repository COUNTS; no sender, no URLs, no node ids, no profile data, no repository names", () => {
    const m = minimise("installation_repositories", full);
    expect(m).not.toBeNull();
    expect(m!.action).toBe("added");
    expect(m!.payload.installation).toEqual({ id: "77", accountLogin: "allofresh", accountType: "Organization", repositorySelection: "selected" });
    expect(m!.payload.repositoryCounts).toEqual({ listed: 0, added: 1, removed: 0 }); // how many it named, not which
    const text = JSON.stringify(m);
    for (const leaked of ["someone", "x@example.com", "avatar", "https://", "node_id", "N\"", "description", "access_tokens", "allofresh/wms", "wms"]) expect(text).not.toContain(leaked);
  });
  it("ping carries nothing", () => {
    expect(minimise("ping", { zen: "Keep it logically awesome.", hook: { id: 1 }, sender: { login: "x" } })).toEqual({ action: null, payload: { installation: null, repositoryCounts: { listed: 0, added: 0, removed: 0 } } });
  });
  it("rejects a payload that is not shaped as expected", () => {
    expect(minimise("installation", null)).toBeNull();
    expect(minimise("installation", [])).toBeNull();
    expect(minimise("installation", { action: "created" })).toBeNull();
    expect(minimise("installation", { installation: { id: -1, account: { login: "a" } } })).toBeNull();
    expect(minimise("installation", { installation: { id: 1, account: { login: "" } } })).toBeNull();
    expect(minimise("installation", { installation: { id: 1, account: { login: "a" } }, repositories: "x" })).toBeNull();
    expect(minimise("installation", { installation: { id: 1, account: { login: "a" } }, repositories_added: { length: 3 } })).toBeNull();
  });
});

describe("minimise: pull request events become hints, never content", () => {
  const repository = { id: 5001, full_name: "allofresh/wms", private: true, description: "secret project" };
  const SHA = "a".repeat(40);
  const run = (event: Parameters<typeof rawMinimise>[0], payload: unknown) => rawMinimise(event, payload);

  it("pull_request / review / review comment / thread events name the repository and the pull request, and nothing else", () => {
    for (const event of ["pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_review_thread"] as const) {
      const r = run(event, { action: "edited", repository, sender: { login: "x", email: "e@x.com" }, pull_request: { number: 12, title: "Confidential title", body: "secret body", user: { login: "bob" }, head: { sha: SHA } }, comment: { body: "private comment" }, review: { body: "private review" } });
      expect(r).toEqual({ action: "edited", payload: { installation: null, repositoryCounts: { listed: 0, added: 0, removed: 0 }, repository: { id: "5001" }, pullRequestNumbers: [12], headSha: null } });
      const text = JSON.stringify(r);
      for (const leaked of ["Confidential", "secret", "private", "bob", "e@x.com", "wms"]) expect(text).not.toContain(leaked);
    }
  });
  it("an issue comment counts only when the issue is a pull request; a comment on a plain issue is ignored", () => {
    expect(run("issue_comment", { action: "created", repository, issue: { number: 3, pull_request: { url: "x" } }, comment: { body: "hi" } })).toMatchObject({ payload: { pullRequestNumbers: [3] } });
    expect(run("issue_comment", { action: "created", repository, issue: { number: 4 }, comment: { body: "hi" } })).toBe("ignore");
  });
  it("check runs and suites carry their pull request numbers and head commit; a status carries only the commit", () => {
    expect(run("check_run", { action: "completed", repository, check_run: { head_sha: SHA.toUpperCase(), pull_requests: [{ number: 7 }, { number: 9 }], output: { summary: "private log" } } })).toMatchObject({ payload: { pullRequestNumbers: [7, 9], headSha: SHA } });
    expect(run("check_suite", { action: "completed", repository, check_suite: { head_sha: SHA, pull_requests: [] } })).toMatchObject({ payload: { pullRequestNumbers: [], headSha: SHA } });
    expect(run("status", { repository, sha: SHA, state: "success", description: "private" })).toMatchObject({ payload: { pullRequestNumbers: [], headSha: SHA } });
  });
  it("an event with nothing to act on is ignored; a malformed one is refused", () => {
    expect(run("check_run", { repository, check_run: { head_sha: "not-a-sha", pull_requests: [] } })).toBe("ignore");
    expect(run("pull_request", { repository: { id: "x" }, pull_request: { number: 1 } })).toBeNull();
    expect(run("pull_request", { repository, pull_request: { number: -1 } })).toBeNull();
    expect(run("pull_request", { repository, pull_request: {} })).toBeNull();
    expect(run("issue_comment", { repository })).toBeNull();
    expect(run("pull_request", "nope")).toBeNull();
  });
  it("caps the number of pull requests a single check event may name", () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ number: i + 1 }));
    const r = run("check_suite", { repository, check_suite: { head_sha: SHA, pull_requests: many } });
    expect(r !== "ignore" && r !== null && r.payload.pullRequestNumbers!.length).toBe(50);
  });
});

