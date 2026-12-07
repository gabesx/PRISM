import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may call each PRISM endpoint, through the REAL capability code (lib/prism/access + gate). Only the session lookup, the feature switch
 * and the data layer are replaced. "Passed the gate" is observed as the data layer having been called; a refused call must be shown to have
 * loaded nothing. The matrix is the contract: global capabilities (prism_access / prism_manage) are separate from each other, from
 * access_performance and from repository grants, and prism_manage never stands in for prism_access.
 */
const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flag = { on: true };
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => flag.on, allowedAccountLogin: async () => "allofresh", GITHUB_LOGIN: /^[A-Za-z0-9-]{1,39}$/ }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => null, setSetting: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit/security", () => ({ recordSecurityEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, count: 1, retryAfterSeconds: 60 }) }));

const data = {
  readable: vi.fn(async () => []),
  listRepos: vi.fn(async () => []),
  setStatus: vi.fn(async () => ({ ok: true, status: "onboarded" })),
  listGrants: vi.fn(async () => []),
  addGrant: vi.fn(async () => ({ ok: true, id: 1, changed: "added" })),
  revoke: vi.fn(async () => true),
  capUsers: vi.fn(async () => []),
  setCap: vi.fn(async () => "ok"),
  health: vi.fn(async () => ({ state: "ok" })),
  reconcile: vi.fn(async () => ({ ok: true, error: null, installations: 0, failed: 0 })),
  sweep: vi.fn(async () => ({ claimed: 0, done: 0, failed: 0, pruned: 0 })),
  list: vi.fn(async () => ({ view: "all", items: [], counts: { open: 0, closed: 0 }, identity: null, query: {}, freshness: {} })),
  facets: vi.fn(async () => ({ repositories: [], authors: [], labels: [], assignees: [] })),
  setExecutor: vi.fn(async () => ({ ok: true, executor: null, changed: false })),
  createNote: vi.fn(async () => ({ ok: true, id: 1 })),
  editNote: vi.fn(async () => ({ ok: true, id: 2 })),
  deleteNote: vi.fn(async () => ({ ok: true, id: 2 })),
  listNotif: vi.fn(async () => ({ unread: 0, items: [] })),
  markRead: vi.fn(async () => 0),
  docs: vi.fn(async () => ({ ok: true, value: {} })),
  docsScope: vi.fn(async () => null),
  docsConn: vi.fn(async () => ({ status: "none" })),
  docsDisconnect: vi.fn(async () => false),
};
vi.mock("@/lib/prism/scope", () => ({ readableRepositories: data.readable, grantLevelFor: async () => null }));
vi.mock("@/lib/prism/repositories", () => ({ listRepositories: data.listRepos, setRepositoryStatus: data.setStatus }));
vi.mock("@/lib/prism/grants", () => ({ listGrants: data.listGrants, addGrant: data.addGrant, revokeGrant: data.revoke, listCapabilityUsers: data.capUsers, setCapability: data.setCap }));
vi.mock("@/lib/prism/installations", () => ({ healthSnapshot: data.health, runReconciliationFromEnv: data.reconcile }));
vi.mock("@/lib/prism/process", () => ({ sweepInbox: data.sweep }));
vi.mock("@/lib/prism/pulls/executor", () => ({ setExecutor: data.setExecutor }));
vi.mock("@/lib/prism/pulls/notes", () => ({ createNote: data.createNote, editNote: data.editNote, deleteNote: data.deleteNote }));
vi.mock("@/lib/prism/pulls/notifications", () => ({ listNotifications: data.listNotif, markNotificationsRead: data.markRead }));
vi.mock("@/lib/prism/docs/service", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/docs/service")>()), withDocs: data.docs, docsScope: data.docsScope }));
vi.mock("@/lib/prism/docs/connection", () => ({ connectionState: data.docsConn, deleteConnection: data.docsDisconnect }));
vi.mock("@/lib/prism/pulls/list", () => ({ listPullRequests: data.list, listFacets: data.facets }));

type Call = { name: string; need: "manage" | "access" | "comment"; offSwitch: "works" | "404"; load: () => Promise<object>; method: string; url: string; body?: unknown; params?: Record<string, string>; touched: () => number };
const sum = (...fns: { mock: { calls: unknown[] } }[]) => () => fns.reduce((n, f) => n + f.mock.calls.length, 0);
const calls: Call[] = [
  { name: "config save", need: "manage", offSwitch: "works", load: () => import("./config/route"), method: "PUT", url: "config", body: { enabled: true }, touched: () => 0 },
  { name: "health read", need: "manage", offSwitch: "works", load: () => import("./health/route"), method: "GET", url: "health", touched: sum(data.health) },
  { name: "health check now", need: "manage", offSwitch: "404", load: () => import("./health/route"), method: "POST", url: "health", touched: sum(data.reconcile, data.sweep) },
  { name: "repositories list", need: "manage", offSwitch: "works", load: () => import("./repositories/route"), method: "GET", url: "repositories", touched: sum(data.listRepos) },
  { name: "repository onboard", need: "manage", offSwitch: "404", load: () => import("./repositories/[id]/route"), method: "PATCH", url: "repositories/1", body: { status: "onboarded" }, touched: sum(data.setStatus) },
  { name: "grants list", need: "manage", offSwitch: "works", load: () => import("./grants/route"), method: "GET", url: "grants", touched: sum(data.listGrants) },
  { name: "grant add", need: "manage", offSwitch: "404", load: () => import("./grants/route"), method: "POST", url: "grants", body: { userId: 2, repositoryId: 1, level: "viewer" }, touched: sum(data.addGrant) },
  { name: "grant revoke", need: "manage", offSwitch: "404", load: () => import("./grants/route"), method: "DELETE", url: "grants?id=1", touched: sum(data.revoke) },
  { name: "capabilities list", need: "manage", offSwitch: "works", load: () => import("./capabilities/route"), method: "GET", url: "capabilities", touched: sum(data.capUsers) },
  { name: "capability set", need: "manage", offSwitch: "404", load: () => import("./capabilities/route"), method: "PUT", url: "capabilities", body: { userId: 2, capability: "prism_access", enabled: true }, touched: sum(data.setCap) },
  { name: "pull request list", need: "access", offSwitch: "404", load: () => import("./pull-requests/route"), method: "GET", url: "pull-requests", touched: sum(data.list) },
  { name: "pull request list, a personal view", need: "access", offSwitch: "404", load: () => import("./pull-requests/route"), method: "GET", url: "pull-requests?view=authored&q=author%3A%40me", touched: sum(data.list) },
  { name: "pull request filter options", need: "access", offSwitch: "404", load: () => import("./pull-requests/facets/route"), method: "GET", url: "pull-requests/facets", touched: sum(data.facets) },
  { name: "pull request executor set", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/executor/route"), method: "PUT", url: "pull-requests/1/executor", body: { userId: 2 }, touched: sum(data.setExecutor) },
  { name: "dashboard comment add", need: "comment", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/route"), method: "POST", url: "pull-requests/1/notes", body: { body: "hi" }, touched: sum(data.createNote) },
  { name: "dashboard comment edit", need: "comment", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/[noteId]/route"), method: "PATCH", url: "pull-requests/1/notes/2", body: { body: "hi" }, params: { id: "1", noteId: "2" }, touched: sum(data.editNote) },
  { name: "dashboard comment delete", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/[noteId]/route"), method: "DELETE", url: "pull-requests/1/notes/2", params: { id: "1", noteId: "2" }, touched: sum(data.deleteNote) },
  { name: "notifications list", need: "access", offSwitch: "404", load: () => import("./notifications/route"), method: "GET", url: "notifications", touched: sum(data.listNotif) },
  { name: "notifications mark read", need: "access", offSwitch: "404", load: () => import("./notifications/read/route"), method: "POST", url: "notifications/read", body: { all: true }, touched: sum(data.markRead) },
  { name: "docs connection state", need: "access", offSwitch: "404", load: () => import("./docs/connection/route"), method: "GET", url: "docs/connection", touched: sum(data.docsScope, data.docsConn) },
  { name: "docs disconnect", need: "access", offSwitch: "404", load: () => import("./docs/connection/route"), method: "DELETE", url: "docs/connection", touched: sum(data.docsDisconnect) },
  { name: "docs connect start", need: "access", offSwitch: "404", load: () => import("./docs/connect/route"), method: "GET", url: "docs/connect", touched: sum(data.docsScope) },
  { name: "docs connect callback", need: "access", offSwitch: "404", load: () => import("./docs/connect/callback/route"), method: "GET", url: "docs/connect/callback?state=x&code=y", touched: sum(data.docsScope) },
  { name: "docs repositories", need: "access", offSwitch: "404", load: () => import("./docs/repositories/route"), method: "GET", url: "docs/repositories", touched: sum(data.docs) },
  { name: "docs tree", need: "access", offSwitch: "404", load: () => import("./docs/tree/route"), method: "GET", url: "docs/tree?repositoryId=1", touched: sum(data.docs) },
  { name: "docs document", need: "access", offSwitch: "404", load: () => import("./docs/document/route"), method: "GET", url: "docs/document?repositoryId=1&path=README.md", touched: sum(data.docs) },
  { name: "docs image", need: "access", offSwitch: "404", load: () => import("./docs/image/route"), method: "GET", url: "docs/image?repositoryId=1&doc=README.md&path=a.png", touched: sum(data.docs) },
  { name: "my repositories", need: "access", offSwitch: "404", load: () => import("./me/repositories/route"), method: "GET", url: "me/repositories", touched: sum(data.readable) },
];

const invoke = async (c: Call, params: Record<string, string> = c.params ?? { id: "1" }): Promise<number> => {
  const mod = (await c.load()) as Record<string, (r: NextRequest, ctx?: unknown) => Promise<Response>>;
  const req = new NextRequest(`http://localhost/api/prism/${c.url}`, { method: c.method, ...(c.body ? { body: JSON.stringify(c.body), headers: { "content-type": "application/json" } } : {}) });
  try {
    return (await mod[c.method](req, { params: Promise.resolve(params) })).status;
  } catch {
    return 599; // threw after the gate (a stub): the gate itself was passed
  }
};
const as = (role: string | null, extra: string[] | null = null) => {
  auth.user = role ? { id: 5, role, extraPermissions: extra ? JSON.stringify(extra) : null } : null;
};

beforeEach(() => {
  flag.on = true;
  Object.values(data).forEach((f) => f.mockClear());
});

describe.each(calls)("$name", (c) => {
  const holder = c.need === "manage" ? () => as("admin") : c.need === "comment" ? () => as("user", ["prism_access", "prism_comment"]) : () => as("user", ["prism_access"]);
  // comment routes: prism_access alone must not comment; access routes: admin = prism_manage WITHOUT prism_access
  const wrongCapability = c.need === "manage" ? () => as("user", ["prism_access", "prism_comment"]) : c.need === "comment" ? () => as("user", ["prism_access"]) : () => as("admin");

  it("refuses no session with 401 and loads nothing", async () => {
    as(null);
    expect(await invoke(c)).toBe(401);
    expect(c.touched()).toBe(0);
  });
  it("refuses a plain user and a manager/supervisor with no PRISM capability with 403", async () => {
    for (const role of ["user", "manager", "supervisor"]) {
      as(role);
      expect(await invoke(c), role).toBe(403);
      expect(c.touched()).toBe(0);
    }
  });
  it("refuses the other capability: prism_manage does not open prism_access routes, and prism_access/prism_comment do not open manage routes", async () => {
    wrongCapability();
    expect(await invoke(c)).toBe(403);
    expect(c.touched()).toBe(0);
  });
  it("lets exactly the holder of its capability through, with no access_performance needed", async () => {
    holder();
    const status = await invoke(c);
    expect([401, 403, 404]).not.toContain(status);
  });
  it(c.offSwitch === "works" ? "still works while PRISM is switched off (an administrator needs it to switch PRISM on)" : "answers 404 while PRISM is switched off and loads nothing", async () => {
    flag.on = false;
    holder();
    const status = await invoke(c);
    if (c.offSwitch === "works") expect(status).not.toBe(404);
    else {
      expect(status).toBe(404);
      expect(c.touched()).toBe(0);
    }
  });
});

describe("route coverage: a new PRISM route must be added to this matrix and must use the gate", () => {
  const ROOT = join(process.cwd(), "src/app/api/prism");
  const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? routeFiles(join(dir, n)) : n === "route.ts" ? [join(dir, n)] : []));
  const files = routeFiles(ROOT).map((f) => relative(ROOT, f).split(sep).join("/"));

  it("lists every route file except the webhook (which authenticates by signature, tested on its own)", () => {
    const covered = new Set(calls.map((c) => `${c.url.split("?")[0].replace(/\/1(\/|$)/, "/[id]$1").replace(/\/2(\/|$)/, "/[noteId]$1")}/route.ts`));
    for (const f of files.filter((x) => !x.startsWith("webhooks/"))) expect(covered.has(f), `${f} is not in the authorization matrix`).toBe(true);
  });
  it("every non-webhook route calls prismGate and none reads owner/repo names from the request", () => {
    for (const f of files.filter((x) => !x.startsWith("webhooks/"))) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).toContain("prismGate(");
      expect(src, `${f} must not take a GitHub owner or repository name from the client`).not.toMatch(/searchParams\.get\(["'](owner|repo|repository|full_?name)["']\)|body\??\.(owner|repo|fullName|full_name)\b/);
    }
  });
});
