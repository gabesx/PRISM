import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentGeneration, forgetPerson, heldCount, hold } from "@/lib/prism/docs/etagCache";
import { resetRateLimitMemory } from "@/lib/rateLimit";

/**
 * GitHub Docs through the REAL routes, gate and service, against a fake GitHub with two accounts that can read different private repositories.
 * Only the session, the feature switch, the stored connection and the network are replaced. What is proven: each person sees only what GitHub
 * lets THEM read, nothing outside the organisation ever appears, an unauthorised tree/document/image request is denied (including after
 * access is revoked), and only Markdown can be previewed.
 */
const session = { id: 0 as number };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => (session.id ? { id: session.id, role: "user", extraPermissions: JSON.stringify(["prism_access"]) } : null), hasPermission: () => true }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => true, allowedAccountLogin: async () => "allofresh" }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => null, setSetting: vi.fn() }));
vi.mock("@/lib/prism/scope", () => ({ readableRepositories: async () => [], grantLevelFor: async () => null }));
const audit = vi.fn(async () => undefined);
vi.mock("@/lib/db", () => ({ prisma: { prismInstallation: { findFirst: async () => ({ githubId: BigInt(777) }) }, prismPullRequest: { findMany: async () => [] }, auditLog: { create: audit } } }));

// The stored connections: who holds which token, and whether it needs reconnecting.
vi.mock("@/lib/prism/docs/credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/docs/credentials")>()), loadDocsAuthConfig: async () => ({ ok: true, config: { clientId: "Iv1.abcdef123456", clientSecret: "secret" } }) }));

const conns = new Map<number, { token: string; refreshed?: string; status: "active" | "needs_reconnect" }>();
const reconnectMarks: number[] = [];
vi.mock("@/lib/prism/docs/connection", () => ({
  userToken: async (userId: number, _cfg: unknown, o: { refused?: string } = {}) => {
    const c = conns.get(userId);
    if (!c) return { ok: false, reason: "not_connected" };
    if (c.status !== "active") return { ok: false, reason: "needs_reconnect" };
    if (o.refused === c.token) {
      if (!c.refreshed) {
        reconnectMarks.push(userId); // the real userToken marks the connection itself when a refresh is refused
        c.status = "needs_reconnect";
        return { ok: false, reason: "needs_reconnect" };
      }
      c.token = c.refreshed;
    }
    return { ok: true, token: c.token, githubUserId: BigInt(userId) };
  },
  markNeedsReconnect: async (id: number, token: string) => {
    const c = conns.get(id);
    if (c?.token !== token) return false;
    reconnectMarks.push(id);
    c.status = "needs_reconnect";
    return true;
  },
  markOk: async () => undefined,
  connectionState: async () => ({ status: "none" }),
  deleteConnection: async () => ({ removed: true, revoked: false }),
}));

process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key";

// ---- the fake GitHub ---------------------------------------------------------------------------------------------------------------------
const REPOS: Record<string, { id: number; full: string; files: Record<string, string | { raw: string; symlink?: boolean }> }> = {
  "1": { id: 1, full: "allofresh/web", files: { "README.md": "# Web\n![shot](docs/img/shot.png)\n![svg](docs/img/chart.svg)\n[guide](docs/guide.md)", "docs/guide.md": "# Guide\n", "docs/broken.md": "[gone](nope.md) ![x](img/none.png) [ok](guide.md) [h](#nothing) [w](https://example.com/x)\n\n# Real\n[r](#real)", "docs/img/shot.png": "PNGDATA", "docs/img/chart.svg": "<svg onload=alert(1)/>", "src/main.ts": "export {}", "data/config.json": "{\"a\":1}", "docs/manual.pdf": "%PDF-1.4", "secrets.png": "SHOULD-NOT-LEAK", "link.md": { raw: "x", symlink: true } } },
  "2": { id: 2, full: "allofresh/payroll", files: { "README.md": "# Payroll (private)\n![x](a.png)", "a.png": "PAYROLLPNG" } },
  "9": { id: 9, full: "outsider/other", files: { "README.md": "# Other org" } },
};
// token -> repositories that account can read. Alice: web + payroll (+ the outsider repo, which an installation of another org could expose). Bob: web.
const ACCESS: Record<string, string[]> = { ghu_alice: ["1", "2", "9"], ghu_alice2: ["1", "2", "9"], ghu_bob: ["1"] };
const SHA = "c".repeat(40);
const revoked = new Set<string>();
const log: string[] = [];
let limited = false;
let truncated = false;
let lastSearch = "";
let etags = false;
const conditional: string[] = [];

const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const repoJson = (r: (typeof REPOS)[string]) => ({ id: r.id, full_name: r.full, default_branch: "main", private: true, archived: false });
vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  const u = new URL(url);
  const token = String((init.headers as Record<string, string>).Authorization ?? "").replace("Bearer ", "");
  log.push(`${token} ${u.pathname}`);
  if (limited) return new Response("{}", { status: 403, headers: { "retry-after": "30" } });
  if (!ACCESS[token] || revoked.has(token)) return j({ message: "Bad credentials" }, 401);
  const answer = await reply(u, token, init);
  if (!etags || !answer.ok || u.pathname.startsWith("/search")) return answer;
  // Like GitHub: the tag names the content, and access is judged before it is compared.
  const body = await answer.text();
  const tag = `"${createHash("sha1").update(body).digest("hex")}"`;
  const asked = (init.headers as Record<string, string>)["If-None-Match"];
  if (asked) conditional.push(`${token} ${u.pathname}`);
  if (asked === tag) return new Response(null, { status: 304, headers: { etag: tag } });
  return new Response(body, { status: 200, headers: { ...Object.fromEntries(answer.headers), etag: tag } });
});
async function reply(u: URL, token: string, init: RequestInit): Promise<Response> {
  const can = ACCESS[token];
  if (u.pathname === "/search/code") {
    lastSearch = u.searchParams.get("q") ?? "";
    return j({ items: [
      { path: "docs/guide.md", repository: { full_name: "allofresh/web" }, text_matches: [{ fragment: "read the  guide\nnow" }] },
      { path: "src/main.ts", repository: { full_name: "allofresh/web" }, text_matches: [{ fragment: "code" }] },
      { path: "README.md", repository: { full_name: "allofresh/payroll" }, text_matches: [{ fragment: "salary" }] },
      { path: "elsewhere.md", repository: { full_name: "other/repo" }, text_matches: [{ fragment: "x" }] },
      { path: "../x.md", repository: { full_name: "allofresh/web" } },
    ] });
  }
  let m = u.pathname.match(/^\/user\/installations\/777\/repositories$/);
  if (m) return j({ repositories: can.map((id) => repoJson(REPOS[id])) });
  m = u.pathname.match(/^\/repositories\/(\d+)(\/.*)?$/);
  if (!m || !can.includes(m[1])) return j({ message: "Not Found" }, 404);
  const repo = REPOS[m[1]];
  if (!m[2]) return j(repoJson(repo));
  if (m[2] === `/commits/${SHA}`) return j({ files: [{ filename: "docs/guide.md", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-# Old\n+# Guide" }, { filename: "docs/img/shot.png", status: "added" }] });
  if (m[2].startsWith("/commits/")) return j({}, 404);
  if (m[2].startsWith("/commits")) return j(u.searchParams.get("path") === "docs/guide.md" ? [{ sha: "ABCDEF1234567", commit: { message: "Tidy the guide\n\nbody", author: { name: "Ayu", date: "2026-12-01T10:00:00Z" } }, author: { login: "ayu-dev" } }] : []);
  if (m[2] === "/branches") return j(["feature/x", "main", "dev"].map((name) => ({ name })));
  if (m[2].startsWith("/git/trees/")) return j({ truncated, tree: Object.entries(repo.files).map(([path, v]) => ({ path, type: "blob", mode: typeof v === "object" && v.symlink ? "120000" : "100644" })) });
  if (m[2].startsWith("/contents/")) {
    const path = decodeURIComponent(m[2].slice("/contents/".length));
    const v = repo.files[path];
    if (v === undefined) return j({ message: "Not Found" }, 404);
    const text = typeof v === "string" ? v : v.raw;
    if (path === "docs/huge.md") return j({ type: "file", encoding: "none", size: 1_500_000, content: "" });
    if (String((init.headers as Record<string, string>).Accept).includes("raw")) return new Response(text, { status: 200, headers: { "content-type": "application/vnd.github.raw+json; charset=utf-8" } });
    return j({ type: typeof v === "object" && v.symlink ? "symlink" : "file", encoding: "base64", size: text.length, content: Buffer.from(text).toString("base64") });
  }
  return j({}, 404);
}

type Handlers = Record<string, (r: NextRequest) => Promise<Response>>;
const routes: Record<string, () => Promise<Handlers>> = {
  repositories: () => import("./repositories/route") as Promise<Handlers>,
  tree: () => import("./tree/route") as Promise<Handlers>,
  document: () => import("./document/route") as Promise<Handlers>,
  image: () => import("./image/route") as Promise<Handlers>,
  branches: () => import("./branches/route") as Promise<Handlers>,
  file: () => import("./file/route") as Promise<Handlers>,
  search: () => import("./search/route") as Promise<Handlers>,
  linkcheck: () => import("./linkcheck/route") as Promise<Handlers>,
  history: () => import("./history/route") as Promise<Handlers>,
  change: () => import("./change/route") as Promise<Handlers>,
};
const route = (name: string) => routes[name]();
const call = async (name: string, qs: Record<string, string> = {}) => {
  const mod = await route(name);
  return mod.GET(new NextRequest(`http://localhost/api/prism/docs/${name}?${new URLSearchParams(qs)}`));
};
const as = (user: "alice" | "bob" | null) => { session.id = user === "alice" ? 1 : user === "bob" ? 2 : 0; };
const githubCalls = () => log.filter((l) => !l.endsWith("/repositories") && l.length > 0).length;

beforeEach(() => {
  conns.clear();
  conns.set(1, { token: "ghu_alice", refreshed: "ghu_alice2", status: "active" });
  conns.set(2, { token: "ghu_bob", status: "active" });
  revoked.clear();
  reconnectMarks.length = 0;
  log.length = 0;
  limited = false;
  truncated = false;
  etags = false;
  conditional.length = 0;
  as("alice");
});

describe("two GitHub accounts with different access", () => {
  it("each person sees only the repositories GitHub lets them read, and never one outside the organisation", async () => {
    const names = async () => ((await (await call("repositories")).json()).repositories as { fullName: string }[]).map((r) => r.fullName);
    expect(await names()).toEqual(["allofresh/payroll", "allofresh/web"]);
    as("bob");
    expect(await names()).toEqual(["allofresh/web"]);
    expect(log.every((l) => l.startsWith("ghu_alice ") || l.startsWith("ghu_bob "))).toBe(true); // always the caller's own token, never a shared one
    const bobCalls = log.filter((l) => l.startsWith("ghu_bob"));
    expect(bobCalls.every((l) => l === "ghu_bob /user/installations/777/repositories")).toBe(true);
  });
  it("the outside organisation's repository (which GitHub returned to Alice) never appears, and its tree/document are 404", async () => {
    const body = JSON.stringify(await (await call("repositories")).json());
    expect(body).not.toContain("outsider");
    expect((await call("tree", { repositoryId: "9" })).status).toBe(404);
    expect((await call("document", { repositoryId: "9", path: "README.md" })).status).toBe(404);
  });
  it("Bob cannot read Alice's private repository through the tree, the document or the image endpoint", async () => {
    as("bob");
    expect((await call("tree", { repositoryId: "2" })).status).toBe(404);
    expect((await call("document", { repositoryId: "2", path: "README.md" })).status).toBe(404);
    expect((await call("image", { repositoryId: "2", doc: "README.md", path: "a.png" })).status).toBe(404);
    expect(log.some((l) => l.includes("/contents/"))).toBe(false); // refused before any file was even requested
    as("alice");
    expect((await call("tree", { repositoryId: "2" })).status).toBe(200);
    expect((await (await call("document", { repositoryId: "2", path: "README.md" })).json()).markdown).toContain("Payroll");
  });
  it("nobody signed in, or signed in but never connected to GitHub, is refused and GitHub is never called", async () => {
    as(null);
    for (const [n, q] of [["repositories", {}], ["tree", { repositoryId: "1" }], ["document", { repositoryId: "1", path: "README.md" }], ["image", { repositoryId: "1", doc: "README.md", path: "docs/img/shot.png" }]] as const) {
      expect((await call(n, q)).status, n).toBe(401);
    }
    as("alice");
    conns.delete(1);
    const r = await call("tree", { repositoryId: "1" });
    expect(r.status).toBe(401);
    expect((await r.json()).code).toBe("not_connected");
    expect(log).toEqual([]);
  });
});

describe("after access is revoked", () => {
  it("a revoked token is denied on tree, document and image, the connection is marked for reconnect, and the next request does not call GitHub at all", async () => {
    revoked.add("ghu_alice");
    revoked.add("ghu_alice2"); // the refresh also fails: really revoked
    conns.get(1)!.refreshed = undefined;
    const t = await call("tree", { repositoryId: "1" });
    expect(t.status).toBe(401);
    expect((await t.json()).code).toBe("reconnect");
    expect(reconnectMarks).toEqual([1]);
    log.length = 0;
    for (const [n, q] of [["tree", { repositoryId: "1" }], ["document", { repositoryId: "1", path: "README.md" }], ["image", { repositoryId: "1", doc: "README.md", path: "docs/img/shot.png" }], ["repositories", {}]] as const) {
      const r = await call(n, q);
      expect(r.status, n).toBe(401);
      expect((await r.json()).code).toBe("reconnect");
    }
    expect(log).toEqual([]);
  });
  it("an expired access token is refreshed once and the read is retried with the new token", async () => {
    revoked.add("ghu_alice"); // GitHub says 401 for the old access token; the refresh token still works
    const r = await call("tree", { repositoryId: "1" });
    expect(r.status).toBe(200);
    expect(log.filter((l) => l.startsWith("ghu_alice2")).length).toBeGreaterThan(0);
    expect(reconnectMarks).toEqual([]);
  });
  it("losing access to ONE repository (GitHub now answers 404) is a plain 404, not a reconnect", async () => {
    ACCESS.ghu_alice = ["1", "9"];
    try {
      expect((await call("tree", { repositoryId: "2" })).status).toBe(404);
      expect(reconnectMarks).toEqual([]);
    } finally {
      ACCESS.ghu_alice = ["1", "2", "9"];
    }
  });
  it("a rate limit is 429 with Retry-After, not an authorization verdict", async () => {
    limited = true;
    const r = await call("tree", { repositoryId: "1" });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(reconnectMarks).toEqual([]);
  });
});

describe("file types, enforced by the server", () => {
  it("the document endpoint refuses every unsupported or non-text path before asking GitHub", async () => {
    for (const path of ["src/main.ts", "docs/img/shot.png", "secrets.png", "README", "docs", ".md", "README.md.txt"]) {
      expect((await call("document", { repositoryId: "1", path })).status, path).toBe(415);
    }
    for (const path of ["../x.md", "/etc/passwd", "a//b.md", "docs/./x.md", ""]) expect([404, 415], path).toContain((await call("document", { repositoryId: "1", path })).status);
    expect(githubCalls()).toBe(0);
  });
  it("a percent-encoded dot-dot is just an ordinary file name: it reaches GitHub percent-encoded (as %25), so it cannot climb", async () => {
    expect((await call("document", { repositoryId: "1", path: "docs/%2e%2e/x.md" })).status).toBe(404);
    expect(log.some((l) => l.includes("/contents/docs/%252e%252e/x.md"))).toBe(true);
  });
  it("a symlink named .md is not served (GitHub says it is a symlink, not a file)", async () => {
    expect((await call("document", { repositoryId: "1", path: "link.md" })).status).toBe(404);
  });
  it("a Markdown file is returned with its repository", async () => {
    const r = await call("document", { repositoryId: "1", path: "docs/guide.md" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ path: "docs/guide.md", markdown: "# Guide\n", repository: { fullName: "allofresh/web", defaultBranch: "main" } });
  });
  it("the tree lists every entry (the page decides what is clickable) and marks only the supported kinds openable", async () => {
    const body = await (await call("tree", { repositoryId: "1" })).json();
    const open = (body.entries as { path: string; openable: boolean }[]).filter((e) => e.openable).map((e) => e.path).sort();
    expect(open).toEqual(["README.md", "data/config.json", "docs/broken.md", "docs/guide.md", "docs/img/chart.svg", "docs/img/shot.png", "docs/manual.pdf", "secrets.png"]);
  });
});

describe("other file kinds", () => {
  it("returns a JSON file as text with its kind", async () => {
    const r = await call("document", { repositoryId: "1", path: "data/config.json" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ path: "data/config.json", kind: "json", markdown: '{"a":1}' });
  });
  it("the file endpoint serves a picture sandboxed and a PDF as a PDF, both uncached", async () => {
    const png = await call("file", { repositoryId: "1", path: "docs/img/shot.png" });
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("content-security-policy")).toContain("sandbox");
    expect(png.headers.get("cache-control")).toBe("private, no-store");
    expect(await png.text()).toBe("PNGDATA");
    const pdf = await call("file", { repositoryId: "1", path: "docs/manual.pdf" });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await pdf.text()).toBe("%PDF-1.4");
  });
  it("the file endpoint refuses text and unsupported files before asking GitHub, and the document endpoint refuses pictures", async () => {
    log.length = 0;
    for (const path of ["README.md", "data/config.json", "src/main.ts", "LICENSE"]) expect((await call("file", { repositoryId: "1", path })).status, path).toBe(415);
    expect((await call("document", { repositoryId: "1", path: "docs/manual.pdf" })).status).toBe(415);
    expect(githubCalls()).toBe(0);
  });
  it("a person who cannot read the repository cannot fetch its files", async () => {
    as("bob");
    expect((await call("file", { repositoryId: "2", path: "a.png" })).status).toBe(404);
  });
});

describe("search", () => {
  it("finds Markdown in the repository through GitHub code search with the caller's token, and keeps only safe Markdown results of that repository", async () => {
    as("alice");
    const r = await call("search", { repositoryId: "1", q: "guide" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ defaultBranch: "main", hits: [{ path: "docs/guide.md", fragments: ["read the guide now"] }] });
    expect(lastSearch).toBe('"guide" repo:allofresh/web extension:md');
  });
  it("cannot be used to search anywhere else: quotes and qualifiers typed by the person stay inside one quoted phrase", async () => {
    as("alice");
    await call("search", { repositoryId: "1", q: 'x" repo:outsider/other "y' });
    expect(lastSearch).toBe('"x repo:outsider/other y" repo:allofresh/web extension:md');
    expect((await call("search", { repositoryId: "1", q: "a" })).status).toBe(400);
    expect((await call("search", { repositoryId: "1" })).status).toBe(400);
  });
  it("a repository the person cannot read is a 404, and a signed-out request is refused without calling GitHub", async () => {
    as("bob");
    expect((await call("search", { repositoryId: "2", q: "payroll" })).status).toBe(404);
    as(null);
    log.length = 0;
    expect([401, 403, 404]).toContain((await call("search", { repositoryId: "1", q: "guide" })).status);
    expect(githubCalls()).toBe(0);
  });
});

describe("limits and answers", () => {
  it("allows ten searches a minute, as GitHub does", async () => {
    resetRateLimitMemory();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call("search", { repositoryId: "1", q: "guide" })).status);
    resetRateLimitMemory();
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
  });
  it("disconnecting says whether GitHub confirmed that the access is gone", async () => {
    const { DELETE } = await import("./connection/route");
    const r = await DELETE(new NextRequest("http://localhost/api/prism/docs/connection", { method: "DELETE", headers: { origin: "http://localhost", host: "localhost", "sec-fetch-site": "same-origin" } }));
    expect(await r.json()).toMatchObject({ disconnected: true, revoked: false });
  });
});

describe("link check", () => {
  it("lists relative links, images and heading links that lead nowhere, and ignores web addresses", async () => {
    as("alice");
    const r = await call("linkcheck", { repositoryId: "1" });
    expect(r.status).toBe(200);
    const body = await r.json();
    const broken = (body.issues as { doc: string; kind: string; target: string; reason: string }[]).filter((i) => i.doc === "docs/broken.md");
    expect(broken.map((i) => [i.kind, i.target, i.reason])).toEqual([["link", "nope.md", "missing"], ["image", "img/none.png", "missing"], ["anchor", "#nothing", "no_heading"]]);
    expect(body.issues.some((i: { doc: string }) => i.doc === "docs/guide.md")).toBe(false);
    expect(body.total).toBeGreaterThan(2);
  });
  it("reports no missing file when GitHub cut the file list short, and says that it was", async () => {
    truncated = true;
    const body = await (await call("linkcheck", { repositoryId: "1" })).json();
    expect(body.truncated).toBe(true);
    expect((body.issues as { reason: string }[]).map((i) => i.reason)).toEqual(["no_heading"]);
  });
  it("does not let a person check a repository they cannot read", async () => {
    as("bob");
    expect((await call("linkcheck", { repositoryId: "2" })).status).toBe(404);
  });
});

describe("images", () => {
  it("serves an image the document embeds, sandboxed, uncached, with a fixed type", async () => {
    const r = await call("image", { repositoryId: "1", doc: "README.md", path: "docs/img/shot.png" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toBe("PNGDATA");
    const svg = await call("image", { repositoryId: "1", doc: "README.md", path: "docs/img/chart.svg" });
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
  });
  it("a direct link to any file the document does NOT embed is a 404, even a real image in the same repository, and other files are refused", async () => {
    for (const path of ["secrets.png", "src/main.ts", "README.md", "docs/guide.md", "../x.png", "docs/img/missing.png"]) {
      expect((await call("image", { repositoryId: "1", doc: "README.md", path })).status, path).toBe(404);
    }
    expect((await call("image", { repositoryId: "1", doc: "src/main.ts", path: "docs/img/shot.png" })).status).toBe(404); // the "document" must itself be Markdown
    expect((await call("image", { repositoryId: "1", doc: "docs/guide.md", path: "docs/img/shot.png" })).status).toBe(404); // embedded by README, not by the guide
  });
  it("lists the branches the caller can see (default first) and refuses a repository they cannot read", async () => {
    as("alice");
    expect(await (await call("branches", { repositoryId: "1" })).json()).toMatchObject({ defaultBranch: "main", branches: ["main", "dev", "feature/x"], complete: true });
    as("bob");
    expect((await call("branches", { repositoryId: "2" })).status).toBe(404);
  });

  it("reads another branch when ?ref= names one, never sends a malformed ref to GitHub, and defaults to the default branch", async () => {
    as("alice");
    log.length = 0;
    expect((await call("tree", { repositoryId: "1", ref: "feature/x" })).status).toBe(200);
    expect(log.some((l) => l.endsWith("/git/trees/feature%2Fx"))).toBe(true);
    log.length = 0;
    expect((await call("tree", { repositoryId: "1" })).status).toBe(200);
    expect(log.some((l) => l.endsWith("/git/trees/main"))).toBe(true);
    log.length = 0;
    expect((await call("tree", { repositoryId: "1", ref: "a..b" })).status).toBe(404);
    expect((await call("document", { repositoryId: "1", path: "README.md", ref: "x\\y" })).status).toBe(404);
    expect(log.some((l) => l.includes("/git/trees/") || l.includes("/contents/"))).toBe(false);
  });

  it("every response of every endpoint is private and uncached", async () => {
    for (const r of [await call("repositories"), await call("tree", { repositoryId: "1" }), await call("document", { repositoryId: "1", path: "README.md" }), await call("tree", { repositoryId: "2" }), await call("tree", { repositoryId: "999" })]) {
      expect(r.headers.get("cache-control")).toBe("private, no-store");
    }
  });
});

describe("the page's reads", () => {
  const loadDocsPage = async (...args: Parameters<typeof import("@/lib/prism/docs/page").loadDocsPage>) => (await import("@/lib/prism/docs/page")).loadDocsPage(...args);
  const open = (repoId: string, path: string) => ({ repoId, doc: { path, kind: "markdown" as const }, ref: null });
  it("asks for the repository once, however many parts of the page need it", async () => {
    const r = await loadDocsPage(1, open("1", "docs/guide.md"));
    expect(r).toMatchObject({ ok: true, value: { list: { ok: true }, open: { tree: { ok: true }, document: { ok: true, value: { markdown: "# Guide\n" } }, lastCommit: { authorLogin: "ayu-dev" } } } });
    expect(log.filter((l) => l === "ghu_alice /repositories/1")).toHaveLength(1);
    expect(log).toHaveLength(5); // list, repository, tree, file, last commit
  });
  it("a failed document keeps the tree, and a repository the person cannot read fails on its own", async () => {
    expect(await loadDocsPage(1, open("1", "nope.md"))).toMatchObject({ ok: true, value: { open: { tree: { ok: true }, document: { ok: false, failure: { code: "not_found" } } } } });
    const bob = await loadDocsPage(2, open("2", "README.md"));
    expect(bob).toMatchObject({ ok: true, value: { list: { ok: true }, open: { tree: { ok: false, failure: { code: "not_found" } } } } });
    expect(JSON.stringify(bob)).not.toContain("Payroll");
  });
  it("a refused token is refreshed once for the whole page, and a revoked one is a reconnect", async () => {
    revoked.add("ghu_alice");
    expect(await loadDocsPage(1, open("1", "docs/guide.md"))).toMatchObject({ ok: true, value: { open: { document: { ok: true } } } });
    expect(reconnectMarks).toEqual([]);
    revoked.add("ghu_bob");
    expect(await loadDocsPage(2, open("1", "docs/guide.md"))).toMatchObject({ ok: false, failure: { code: "reconnect" } });
    expect(reconnectMarks).toEqual([2]);
  });
  it("a document that is too large says so, instead of blaming the connection", async () => {
    REPOS["1"].files["docs/huge.md"] = "x";
    try {
      const r = await call("document", { repositoryId: "1", path: "docs/huge.md" });
      expect(r.status).toBe(413);
      expect((await r.json()).code).toBe("too_large");
    } finally {
      delete REPOS["1"].files["docs/huge.md"];
    }
  });
});

describe("search in every repository", () => {
  it("asks for the organisation only, and returns only repositories on the person's own list", async () => {
    resetRateLimitMemory();
    const mine = await (await call("search", { scope: "all", q: 'x" org:outsider' })).json();
    expect(lastSearch).toBe('"x org:outsider" org:allofresh extension:md');
    expect((mine.hits as { repositoryId: string; path: string }[]).map((h) => `${h.repositoryId}/${h.path}`)).toEqual(["1/docs/guide.md", "2/README.md"]);
    as("bob"); // even if GitHub's search were to answer more than Bob may open
    const his = await (await call("search", { scope: "all", q: "guide" })).json();
    expect(his.hits.map((h: { repositoryId: string }) => h.repositoryId)).toEqual(["1"]);
    expect(JSON.stringify(his)).not.toMatch(/payroll|salary/);
  });
  it("counts against the same ten a minute", async () => {
    resetRateLimitMemory();
    for (let i = 0; i < 5; i++) { await call("search", { scope: "all", q: "guide" }); await call("search", { repositoryId: "1", q: "guide" }); }
    expect((await call("search", { scope: "all", q: "guide" })).status).toBe(429);
    resetRateLimitMemory();
  });
});

describe("history", () => {
  it("lists the versions and compares one with the version before it", async () => {
    expect(await (await call("history", { repositoryId: "1", path: "docs/guide.md" })).json()).toMatchObject({ commits: [{ sha: "abcdef1234567", message: "Tidy the guide" }], more: false });
    expect(await (await call("change", { repositoryId: "1", path: "docs/guide.md", sha: SHA })).json()).toMatchObject({ status: "modified", lines: [{ kind: "hunk" }, { kind: "del", text: "# Old" }, { kind: "add", text: "# Guide" }] });
    expect(await (await call("change", { repositoryId: "1", path: "docs/img/shot.png", sha: SHA })).json()).toMatchObject({ status: "added", lines: null });
  });
  it("is refused for a repository the person cannot read, a file that cannot be opened, and a malformed version", async () => {
    as("bob");
    for (const name of ["history", "change"]) {
      expect((await call(name, { repositoryId: "2", path: "README.md", sha: SHA })).status).toBe(404);
      log.length = 0;
      for (const bad of [{ path: "src/main.ts" }, { path: "../x.md" }, { repositoryId: "x" }]) expect((await call(name, { repositoryId: "1", path: "a.md", sha: SHA, ...bad })).status).toBe(404);
      expect(log).toEqual([]);
    }
    for (const sha of ["main", "../../user", "c".repeat(39), ""]) expect((await call("change", { repositoryId: "1", path: "a.md", sha })).status).toBe(404);
    expect((await call("history", { repositoryId: "1", path: "a.md", page: "0&x=1" })).status).toBe(400);
    expect(log).toEqual([]);
  });
});

describe("the README a repository opens with", () => {
  it("is read when no document was asked for", async () => {
    const { loadDocsPage } = await import("@/lib/prism/docs/page");
    expect(await loadDocsPage(1, { repoId: "1", doc: null, ref: null })).toMatchObject({ ok: true, value: { open: { doc: { path: "README.md" }, document: { ok: true } } } });
  });
});

describe("answers kept for a conditional request", () => {
  const read = async () => (await call("document", { repositoryId: "1", path: "docs/guide.md" })).json();
  beforeEach(() => { forgetPerson("1"); forgetPerson("2"); etags = true; });
  it("GitHub is asked every time, conditionally from the second time on, and a change is seen at once", async () => {
    expect((await read()).markdown).toBe("# Guide\n");
    expect(conditional).toEqual([]);
    const before = log.length;
    expect((await read()).markdown).toBe("# Guide\n");
    expect(log.length).toBe(before * 2);
    expect(conditional).toHaveLength(before);
    REPOS["1"].files["docs/guide.md"] = "# New\n";
    try {
      expect((await read()).markdown).toBe("# New\n");
    } finally {
      REPOS["1"].files["docs/guide.md"] = "# Guide\n";
    }
  });
  it("one person's answers are never offered for another, even for the same document", async () => {
    await read();
    as("bob");
    await read();
    expect(conditional).toEqual([]);
    expect(heldCount()).toBeGreaterThan(0);
  });
  it("whoever loses access gets GitHub's refusal, not the kept copy", async () => {
    await read();
    const had = ACCESS.ghu_alice;
    ACCESS.ghu_alice = ["2"];
    try {
      expect((await call("document", { repositoryId: "1", path: "docs/guide.md" })).status).toBe(404);
    } finally {
      ACCESS.ghu_alice = had;
    }
    revoked.add("ghu_alice").add("ghu_alice2");
    expect((await call("document", { repositoryId: "1", path: "docs/guide.md" })).status).toBe(401);
  });
  it("forgetting a person drops theirs only, and an answer still on its way is not kept", async () => {
    await read();
    const one = heldCount();
    as("bob");
    await read();
    forgetPerson("1");
    expect(heldCount()).toBe(one);
    as("alice");
    const asked = currentGeneration();
    forgetPerson("1");
    hold("1", "a", "/x", { etag: "e", body: "b" }, asked);
    expect(heldCount()).toBe(one);
  });
});
