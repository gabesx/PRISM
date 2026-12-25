import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may call each PRISM endpoint, through the REAL capability code (lib/prism/access + gate). Only the session lookup, the feature switch
 * and the data layer are replaced. "Passed the gate" is observed as the data layer having been called; a refused call must be shown to have
 * loaded nothing. The matrix is the contract: there are no roles: everyone the catalogue admits may call every route, so only the session (401) and the feature switch (404) can refuse.
 */
const auth = { user: null as null | { id: number; role: string } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flag = { on: true };
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => flag.on, allowedAccountLogin: async () => "allofresh", GITHUB_LOGIN: /^[A-Za-z0-9-]{1,39}$/ }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => null, setSetting: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit/security", () => ({ recordSecurityEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: async () => ({ allowed: true, count: 1, retryAfterSeconds: 60 }) }));

const data = {
  listRepos: vi.fn(async () => []),
  setStatus: vi.fn(async () => ({ ok: true, status: "onboarded" })),
  health: vi.fn(async () => ({ state: "ok" })),
  reconcile: vi.fn(async () => ({ ok: true, error: null, installations: 0, failed: 0 })),
  sweep: vi.fn(async () => ({ claimed: 0, done: 0, failed: 0, pruned: 0 })),
  activity: vi.fn(async () => ({ items: [], nextBeforeId: null })),
  syncRuns: vi.fn(async () => ({ runs: [], nextBeforeId: null })),
  syncRetry: vi.fn(async () => ({ status: "queued", pullRequests: 0, deliveries: 0 })),
  list: vi.fn(async () => ({ view: "all", items: [], counts: { open: 0, closed: 0 }, identity: null, query: {}, freshness: {} })),
  facets: vi.fn(async () => ({ repositories: [], authors: [], labels: [], assignees: [] })),
  setExecutor: vi.fn(async () => ({ ok: true, executor: null, changed: false })),
  createPerson: vi.fn(async () => ({ ok: true, person: {} })),
  updatePerson: vi.fn(async () => ({ ok: true, person: {} })),
  deletePerson: vi.fn(async () => "ok"),
  createNote: vi.fn(async () => ({ ok: true, id: 1 })),
  editNote: vi.fn(async () => ({ ok: true, id: 2 })),
  resolveNote: vi.fn(async () => ({ ok: true, id: 1 })),
  savedViews: vi.fn(async () => []),
  saveView: vi.fn(async () => ({ ok: true, view: {} })),
  changeView: vi.fn(async () => ({ ok: true, view: {} })),
  dropView: vi.fn(async () => true),
  seen: vi.fn(async () => ({ cleared: false })),
  exportCsv: vi.fn(async () => ({ csv: "", rows: 0, total: 0 })),
  refresh: vi.fn(async () => ({ status: "cooldown", retryAfterSeconds: 5 })),
  deleteNote: vi.fn(async () => ({ ok: true, id: 2 })),
  listNotif: vi.fn(async () => ({ unread: 0, items: [] })),
  markRead: vi.fn(async () => 0),
  counts: vi.fn(async () => ({ assigned: 0, reviewRequests: null })),
  quickSearch: vi.fn(async () => []),
  docs: vi.fn(async () => ({ ok: true, value: {} })),
  docsScope: vi.fn(async () => null),
  docsConn: vi.fn(async () => ({ status: "none" })),
  docsEntries: vi.fn(async () => []),
  docsPin: vi.fn(async () => "ok"),
  docsDisconnect: vi.fn(async () => false),
};
vi.mock("@/lib/prism/scope", () => ({ grantLevelFor: async () => null }));
vi.mock("@/lib/prism/repositories", () => ({ listRepositories: data.listRepos, setRepositoryStatus: data.setStatus }));
vi.mock("@/lib/prism/installations", () => ({ healthSnapshot: data.health, runReconciliationFromEnv: data.reconcile }));
vi.mock("@/lib/prism/activity", () => ({ listActivity: data.activity, isActivityArea: () => true }));
vi.mock("@/lib/prism/sync/runs", () => ({ listSyncRuns: data.syncRuns }));
vi.mock("@/lib/prism/sync/retry", () => ({ retryFailed: data.syncRetry }));
vi.mock("@/lib/prism/process", () => ({ sweepInbox: data.sweep }));
vi.mock("@/lib/prism/pulls/executor", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/pulls/executor")>()), setExecutor: data.setExecutor }));
vi.mock("@/lib/prism/pulls/executorPeople", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/pulls/executorPeople")>()), createExecutorPerson: data.createPerson, updateExecutorPerson: data.updatePerson, deleteExecutorPerson: data.deletePerson }));
vi.mock("@/lib/prism/pulls/notes", () => ({ createNote: data.createNote, editNote: data.editNote, deleteNote: data.deleteNote, setNoteResolved: data.resolveNote }));
vi.mock("@/lib/prism/pulls/savedViews", () => ({ listSavedViews: data.savedViews, createSavedView: data.saveView, updateSavedView: data.changeView, deleteSavedView: data.dropView, SAVED_VIEW_STATUS: {} }));
vi.mock("@/lib/prism/pulls/seen", () => ({ markSeen: data.seen }));
vi.mock("@/lib/prism/pulls/export", () => ({ exportPullRequests: data.exportCsv }));
vi.mock("@/lib/prism/pulls/authorised", () => ({ findAuthorised: async () => ({ repositoryId: 1, number: 1 }) }));
vi.mock("@/lib/prism/sync/refresh", () => ({ requestRefresh: data.refresh }));
vi.mock("@/lib/prism/pulls/notifications", () => ({ listNotifications: data.listNotif, markNotificationsRead: data.markRead }));
vi.mock("@/lib/prism/pulls/quickSearch", () => ({ quickSearch: data.quickSearch }));
vi.mock("@/lib/prism/docs/service", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/docs/service")>()), withDocs: data.docs, docsScope: data.docsScope }));
vi.mock("@/lib/prism/docs/connection", () => ({ connectionState: data.docsConn, deleteConnection: data.docsDisconnect }));
vi.mock("@/lib/prism/docs/entries", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/docs/entries")>()), listEntries: data.docsEntries, setPinned: data.docsPin }));
vi.mock("@/lib/prism/pulls/list", () => ({ listPullRequests: data.list, listFacets: data.facets, countOpenForViews: data.counts }));

type Call = { name: string; need: "manage" | "access" | "comment"; offSwitch: "works" | "404"; load: () => Promise<object>; method: string; url: string; body?: unknown; params?: Record<string, string>; touched: () => number };
const sum = (...fns: { mock: { calls: unknown[] } }[]) => () => fns.reduce((n, f) => n + f.mock.calls.length, 0);
const calls: Call[] = [
  { name: "config save", need: "manage", offSwitch: "works", load: () => import("./config/route"), method: "PUT", url: "config", body: { enabled: true }, touched: () => 0 },
  { name: "health read", need: "manage", offSwitch: "works", load: () => import("./health/route"), method: "GET", url: "health", touched: sum(data.health) },
  { name: "health check now", need: "manage", offSwitch: "404", load: () => import("./health/route"), method: "POST", url: "health", touched: sum(data.reconcile, data.sweep) },
  { name: "repositories list", need: "manage", offSwitch: "works", load: () => import("./repositories/route"), method: "GET", url: "repositories", touched: sum(data.listRepos) },
  { name: "repository onboard", need: "manage", offSwitch: "404", load: () => import("./repositories/[id]/route"), method: "PATCH", url: "repositories/1", body: { status: "onboarded" }, touched: sum(data.setStatus) },
  { name: "pull request list", need: "access", offSwitch: "404", load: () => import("./pull-requests/route"), method: "GET", url: "pull-requests", touched: sum(data.list) },
  { name: "pull request list, a personal view", need: "access", offSwitch: "404", load: () => import("./pull-requests/route"), method: "GET", url: "pull-requests?view=authored&q=author%3A%40me", touched: sum(data.list) },
  { name: "pull request filter options", need: "access", offSwitch: "404", load: () => import("./pull-requests/facets/route"), method: "GET", url: "pull-requests/facets", touched: sum(data.facets) },
  { name: "pull request executor set", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/executor/route"), method: "PUT", url: "pull-requests/1/executor", body: { personId: 2 }, touched: sum(data.setExecutor) },
  { name: "executor person add", need: "manage", offSwitch: "works", load: () => import("./executors/route"), method: "POST", url: "executors", body: { name: "Qya" }, touched: sum(data.createPerson) },
  { name: "executor person update", need: "manage", offSwitch: "works", load: () => import("./executors/[id]/route"), method: "PATCH", url: "executors/1", body: { name: "Qya" }, touched: sum(data.updatePerson) },
  { name: "executor person delete", need: "manage", offSwitch: "works", load: () => import("./executors/[id]/route"), method: "DELETE", url: "executors/1", touched: sum(data.deletePerson) },
  { name: "dashboard comment add", need: "comment", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/route"), method: "POST", url: "pull-requests/1/notes", body: { body: "hi" }, touched: sum(data.createNote) },
  { name: "dashboard comment edit", need: "comment", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/[noteId]/route"), method: "PATCH", url: "pull-requests/1/notes/2", body: { body: "hi" }, params: { id: "1", noteId: "2" }, touched: sum(data.editNote) },
  { name: "dashboard comment delete", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/[noteId]/route"), method: "DELETE", url: "pull-requests/1/notes/2", params: { id: "1", noteId: "2" }, touched: sum(data.deleteNote) },
  { name: "dashboard thread resolve", need: "comment", offSwitch: "404", load: () => import("./pull-requests/[id]/notes/[noteId]/route"), method: "PATCH", url: "pull-requests/1/notes/2", body: { resolved: true }, params: { id: "1", noteId: "2" }, touched: sum(data.resolveNote) },
  { name: "pull request seen mark", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/seen/route"), method: "POST", url: "pull-requests/1/seen", body: { updatedAt: "2026-11-08T00:00:00.000Z" }, touched: sum(data.seen) },
  { name: "pull request refresh", need: "access", offSwitch: "404", load: () => import("./pull-requests/[id]/refresh/route"), method: "POST", url: "pull-requests/1/refresh", touched: sum(data.refresh) },
  { name: "pull request export", need: "access", offSwitch: "404", load: () => import("./pull-requests/export/route"), method: "GET", url: "pull-requests/export", touched: sum(data.exportCsv) },
  { name: "saved views list", need: "access", offSwitch: "404", load: () => import("./views/route"), method: "GET", url: "views", touched: sum(data.savedViews) },
  { name: "saved view add", need: "access", offSwitch: "404", load: () => import("./views/route"), method: "POST", url: "views", body: { name: "Bugs", query: "label:bug" }, touched: sum(data.saveView) },
  { name: "saved view change", need: "access", offSwitch: "404", load: () => import("./views/[id]/route"), method: "PATCH", url: "views/1", body: { pinned: true }, touched: sum(data.changeView) },
  { name: "saved view delete", need: "access", offSwitch: "404", load: () => import("./views/[id]/route"), method: "DELETE", url: "views/1", touched: sum(data.dropView) },
  { name: "notifications list", need: "access", offSwitch: "404", load: () => import("./notifications/route"), method: "GET", url: "notifications", touched: sum(data.listNotif) },
  { name: "notifications mark read", need: "access", offSwitch: "404", load: () => import("./notifications/read/route"), method: "POST", url: "notifications/read", body: { all: true }, touched: sum(data.markRead) },
  { name: "sidebar counts", need: "access", offSwitch: "404", load: () => import("./me/counts/route"), method: "GET", url: "me/counts", touched: sum(data.counts) },
  { name: "quick switcher search", need: "access", offSwitch: "404", load: () => import("./switcher/route"), method: "GET", url: "switcher?q=12", touched: sum(data.quickSearch) },
  { name: "docs connection state", need: "access", offSwitch: "404", load: () => import("./docs/connection/route"), method: "GET", url: "docs/connection", touched: sum(data.docsScope, data.docsConn) },
  { name: "docs disconnect", need: "access", offSwitch: "404", load: () => import("./docs/connection/route"), method: "DELETE", url: "docs/connection", touched: sum(data.docsDisconnect) },
  { name: "docs recent and pinned", need: "access", offSwitch: "404", load: () => import("./docs/recent/route"), method: "GET", url: "docs/recent", touched: sum(data.docsEntries) },
  { name: "docs pin", need: "access", offSwitch: "404", load: () => import("./docs/recent/route"), method: "PATCH", url: "docs/recent", body: { repositoryId: "1", path: "a.md", pinned: true }, touched: sum(data.docsPin) },
  { name: "docs history", need: "access", offSwitch: "404", load: () => import("./docs/history/route"), method: "GET", url: "docs/history?repositoryId=1&path=a.md", touched: sum(data.docs) },
  { name: "docs change", need: "access", offSwitch: "404", load: () => import("./docs/change/route"), method: "GET", url: `docs/change?repositoryId=1&path=a.md&sha=${"a".repeat(40)}`, touched: sum(data.docs) },
  { name: "docs connect start", need: "access", offSwitch: "404", load: () => import("./docs/connect/route"), method: "GET", url: "docs/connect", touched: sum(data.docsScope) },
  { name: "docs connect callback", need: "access", offSwitch: "404", load: () => import("./docs/connect/callback/route"), method: "GET", url: "docs/connect/callback?state=x&code=y", touched: sum(data.docsScope) },
  { name: "docs repositories", need: "access", offSwitch: "404", load: () => import("./docs/repositories/route"), method: "GET", url: "docs/repositories", touched: sum(data.docs) },
  { name: "docs tree", need: "access", offSwitch: "404", load: () => import("./docs/tree/route"), method: "GET", url: "docs/tree?repositoryId=1", touched: sum(data.docs) },
  { name: "docs document", need: "access", offSwitch: "404", load: () => import("./docs/document/route"), method: "GET", url: "docs/document?repositoryId=1&path=README.md", touched: sum(data.docs) },
  { name: "docs image", need: "access", offSwitch: "404", load: () => import("./docs/image/route"), method: "GET", url: "docs/image?repositoryId=1&doc=README.md&path=a.png", touched: sum(data.docs) },
  { name: "docs branches", need: "access", offSwitch: "404", load: () => import("./docs/branches/route"), method: "GET", url: "docs/branches?repositoryId=1", touched: sum(data.docs) },
  { name: "docs search", need: "access", offSwitch: "404", load: () => import("./docs/search/route"), method: "GET", url: "docs/search?repositoryId=1&q=guide", touched: sum(data.docs) },
  { name: "docs link check", need: "access", offSwitch: "404", load: () => import("./docs/linkcheck/route"), method: "GET", url: "docs/linkcheck?repositoryId=1", touched: sum(data.docs) },
  { name: "docs file", need: "access", offSwitch: "404", load: () => import("./docs/file/route"), method: "GET", url: "docs/file?repositoryId=1&path=a.png", touched: sum(data.docs) },
  { name: "activity log", need: "manage", offSwitch: "works", load: () => import("./activity/route"), method: "GET", url: "activity", touched: sum(data.activity) },
  { name: "sync runs", need: "manage", offSwitch: "404", load: () => import("./sync/runs/route"), method: "GET", url: "sync/runs", touched: sum(data.syncRuns) },
  { name: "sync retry", need: "manage", offSwitch: "404", load: () => import("./sync/retry/route"), method: "POST", url: "sync/retry", body: {}, touched: sum(data.syncRetry) },
  { name: "sync now", need: "manage", offSwitch: "404", load: () => import("./sync/route"), method: "POST", url: "sync", touched: sum(data.reconcile) },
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
const as = (role: string | null) => {
  auth.user = role ? { id: 5, role } : null;
};

beforeEach(() => {
  flag.on = true;
  Object.values(data).forEach((f) => f.mockClear());
});

describe.each(calls)("$name", (c) => {
  const holder = () => as("user");

  it("refuses no session with 401 and loads nothing", async () => {
    as(null);
    expect(await invoke(c)).toBe(401);
    expect(c.touched()).toBe(0);
  });
  it("lets every account the catalogue admits through", async () => {
    for (const role of ["user", "manager", "supervisor", "admin"]) {
      as(role);
      expect([401, 403, 404], role).not.toContain(await invoke(c));
    }
  });
  it("lets the holder of its capability through", async () => {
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
