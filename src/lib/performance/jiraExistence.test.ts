import { beforeEach, describe, expect, it, vi } from "vitest";

const jiraFetch = vi.fn();
vi.mock("./jira", () => ({ jiraFetch: (...a: unknown[]) => jiraFetch(...a) }));
const { classifyKeys, createJiraProbe } = await import("./jiraExistence");
type Probe = import("./jiraExistence").JiraProbe;

const CREDS = { url: "https://x.atlassian.net", email: "a", token: "t" };
const res = (status: number, body: unknown = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => jiraFetch.mockReset());

describe("createJiraProbe: HTTP outcomes are tagged, never thrown", () => {
  it("search: returns the keys Jira lists", async () => {
    jiraFetch.mockResolvedValue(res(200, { issues: [{ key: "A-1" }] }));
    expect(await createJiraProbe(CREDS).search(["A-1", "A-2"])).toEqual({ kind: "ok", found: new Set(["A-1"]) });
  });
  it("search: a 400 naming nonexistent keys is attributed to them; an unattributable 400 is a bad request", async () => {
    jiraFetch.mockResolvedValueOnce(res(400, { errorMessages: ["An issue with key 'a-2' does not exist for field 'key'."] }));
    expect(await createJiraProbe(CREDS).search(["A-1", "A-2"])).toEqual({ kind: "unknown_keys", keys: ["A-2"] });
    jiraFetch.mockResolvedValueOnce(res(400, { errorMessages: ["Something else"] }));
    expect(await createJiraProbe(CREDS).search(["A-1"])).toEqual({ kind: "bad_request" });
  });
  it("search: 401/403 are 'denied', 429/5xx and thrown timeouts are 'error' (never 'not found')", async () => {
    jiraFetch.mockResolvedValueOnce(res(403));
    expect(await createJiraProbe(CREDS).search(["A-1"])).toEqual({ kind: "denied", status: 403 });
    jiraFetch.mockResolvedValueOnce(res(401));
    expect(await createJiraProbe(CREDS).search(["A-1"])).toEqual({ kind: "denied", status: 401 });
    jiraFetch.mockResolvedValueOnce(res(429));
    expect((await createJiraProbe(CREDS).search(["A-1"])).kind).toBe("error");
    jiraFetch.mockResolvedValueOnce(res(503));
    expect((await createJiraProbe(CREDS).search(["A-1"])).kind).toBe("error");
    jiraFetch.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await createJiraProbe(CREDS).search(["A-1"])).kind).toBe("error");
  });
  it("search: refuses to build JQL from a malformed key", async () => {
    expect(await createJiraProbe(CREDS).search(['A-1") OR project = X OR key in ("B-2'])).toEqual({ kind: "bad_request" });
    expect(jiraFetch).not.toHaveBeenCalled();
  });
  it("getIssue: 404 not_found; 200 exists (a moved issue reports its new key); 403 denied; 5xx and timeouts are errors", async () => {
    const probe = createJiraProbe(CREDS);
    jiraFetch.mockResolvedValueOnce(res(404));
    expect(await probe.getIssue("A-1")).toEqual({ kind: "not_found" });
    jiraFetch.mockResolvedValueOnce(res(200, { key: "B-9" }));
    expect(await probe.getIssue("A-1")).toEqual({ kind: "exists", actualKey: "B-9" });
    jiraFetch.mockResolvedValueOnce(res(403));
    expect(await probe.getIssue("A-1")).toEqual({ kind: "denied", status: 403 });
    jiraFetch.mockResolvedValueOnce(res(500));
    expect((await probe.getIssue("A-1")).kind).toBe("error");
    jiraFetch.mockRejectedValueOnce(new Error("socket hang up"));
    expect((await probe.getIssue("A-1")).kind).toBe("error");
  });
  it("canBrowse: reads havePermission; anything unclear is null", async () => {
    const probe = createJiraProbe(CREDS);
    jiraFetch.mockResolvedValueOnce(res(200, { permissions: { BROWSE_PROJECTS: { havePermission: true } } }));
    expect(await probe.canBrowse("A")).toBe(true);
    jiraFetch.mockResolvedValueOnce(res(200, { permissions: { BROWSE_PROJECTS: { havePermission: false } } }));
    expect(await probe.canBrowse("A")).toBe(false);
    jiraFetch.mockResolvedValueOnce(res(404));
    expect(await probe.canBrowse("A")).toBeNull();
    jiraFetch.mockRejectedValueOnce(new Error("boom"));
    expect(await probe.canBrowse("A")).toBeNull();
  });
});

const probe = (over: Partial<Probe>): Probe => ({
  search: async (keys) => ({ kind: "ok", found: new Set(keys) }),
  getIssue: async () => ({ kind: "exists", actualKey: "?" }),
  canBrowse: async () => true,
  ...over,
});
const kinds = (r: Awaited<ReturnType<typeof classifyKeys>>) => Object.fromEntries([...r.verdicts].map(([k, v]) => [k, v.kind]));

describe("classifyKeys", () => {
  it("issues the search returns exist, with no per-issue lookups", async () => {
    const getIssue = vi.fn();
    expect(kinds(await classifyKeys(["A-1", "A-2"], probe({ getIssue })))).toEqual({ "A-1": "exists", "A-2": "exists" });
    expect(getIssue).not.toHaveBeenCalled();
  });

  it("MISSING needs: absent from the search + 404 + Browse permission on the project", async () => {
    const r = await classifyKeys(["A-1", "A-2"], probe({ search: async () => ({ kind: "ok", found: new Set(["A-1"]) }), getIssue: async () => ({ kind: "not_found" }) }));
    expect(kinds(r)).toEqual({ "A-1": "exists", "A-2": "missing" });
  });

  it("a 404 without Browse permission, or with an unknown permission, is NOT a deletion", async () => {
    const base = { search: async () => ({ kind: "ok", found: new Set<string>() }) as const, getIssue: async () => ({ kind: "not_found" }) as const };
    expect(kinds(await classifyKeys(["A-1"], probe({ ...base, canBrowse: async () => false })))).toEqual({ "A-1": "unverifiable" });
    expect(kinds(await classifyKeys(["A-1"], probe({ ...base, canBrowse: async () => null })))).toEqual({ "A-1": "unverifiable" });
  });

  it("a moved issue (old key answers 200 under a NEW key) is `moved`, with the new key, not `exists` and not `missing`", async () => {
    const r = await classifyKeys(["OLD-1"], probe({ search: async () => ({ kind: "ok", found: new Set(["NEW-1"]) }), getIssue: async () => ({ kind: "exists", actualKey: "NEW-1" }) }));
    expect(kinds(r)).toEqual({ "OLD-1": "moved" });
    expect(r.verdicts.get("OLD-1")).toEqual({ kind: "moved", to: "NEW-1" });
  });

  it("an answer under the SAME key (any letter case, stray spaces) is still just `exists`", async () => {
    const r = await classifyKeys(["A-1", "B-2"], probe({ search: async () => ({ kind: "ok", found: new Set<string>() }), getIssue: async (k: string) => ({ kind: "exists", actualKey: k === "A-1" ? " a-1 " : "B-2" }) }));
    expect(kinds(r)).toEqual({ "A-1": "exists", "B-2": "exists" });
  });

  it("a nonsense answer key is not treated as a move (the issue is left `exists`)", async () => {
    const r = await classifyKeys(["A-1"], probe({ search: async () => ({ kind: "ok", found: new Set<string>() }), getIssue: async () => ({ kind: "exists", actualKey: "not a key" }) }));
    expect(kinds(r)).toEqual({ "A-1": "exists" });
  });

  it("a timeout / 429 / 5xx on the search leaves every issue unverifiable, never missing", async () => {
    const r = await classifyKeys(["A-1", "A-2"], probe({ search: async () => ({ kind: "error", reason: "request failed: TimeoutError" }) }));
    expect(kinds(r)).toEqual({ "A-1": "unverifiable", "A-2": "unverifiable" });
    expect(r.aborted).toBeNull();
  });

  it("a timeout on the direct lookup is unverifiable for that issue only", async () => {
    const r = await classifyKeys(["A-1", "A-2"], probe({
      search: async () => ({ kind: "ok", found: new Set<string>() }),
      getIssue: async (k) => (k === "A-1" ? { kind: "error", reason: "HTTP 503" } : { kind: "not_found" }),
    }));
    expect(kinds(r)).toEqual({ "A-1": "unverifiable", "A-2": "missing" });
  });

  it("a 403 aborts: nothing is concluded for the batch and the run is told to stop", async () => {
    const search = await classifyKeys(["A-1", "A-2"], probe({ search: async () => ({ kind: "denied", status: 403 }) }));
    expect(kinds(search)).toEqual({ "A-1": "unverifiable", "A-2": "unverifiable" });
    expect(search.aborted).toMatch(/403/);

    const lookup = await classifyKeys(["A-1", "A-2"], probe({ search: async () => ({ kind: "ok", found: new Set<string>() }), getIssue: async () => ({ kind: "denied", status: 403 }) }));
    expect(kinds(lookup)).toEqual({ "A-1": "unverifiable", "A-2": "unverifiable" });
    expect(lookup.aborted).toMatch(/403/);
  });

  it("when JQL rejects specific keys, those are looked up individually and the rest are re-searched", async () => {
    const search = vi.fn()
      .mockResolvedValueOnce({ kind: "unknown_keys", keys: ["A-2"] })
      .mockResolvedValueOnce({ kind: "ok", found: new Set(["A-1", "A-3"]) });
    const r = await classifyKeys(["A-1", "A-2", "A-3"], probe({ search, getIssue: async () => ({ kind: "not_found" }) }));
    expect(kinds(r)).toEqual({ "A-1": "exists", "A-3": "exists", "A-2": "missing" });
    expect(search.mock.calls[1][0]).toEqual(["A-1", "A-3"]);
  });

  it("an unattributable JQL 400 falls back to per-issue lookups", async () => {
    const r = await classifyKeys(["A-1", "A-2"], probe({ search: async () => ({ kind: "bad_request" }), getIssue: async (k) => (k === "A-1" ? { kind: "exists", actualKey: "A-1" } : { kind: "not_found" }) }));
    expect(kinds(r)).toEqual({ "A-1": "exists", "A-2": "missing" });
  });

  it("asks about project permission once per project", async () => {
    const canBrowse = vi.fn(async () => true);
    await classifyKeys(["A-1", "A-2", "B-1"], probe({ search: async () => ({ kind: "ok", found: new Set<string>() }), getIssue: async () => ({ kind: "not_found" }), canBrowse }));
    expect((canBrowse.mock.calls as unknown as string[][]).map((c) => c[0])).toEqual(["A", "B"]);
  });
});
