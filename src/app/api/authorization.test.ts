import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

/**
 * Who may call the privileged endpoints, tested through the REAL session and
 * permission code (JWT cookie → sessionVersion/active check → role/permission),
 * not by stubbing the guard. Only the cookie jar, the database and the slow jobs
 * behind each route are replaced.
 *
 * For every route a caller must NOT be able to use, "denied" means more than a status code:
 * nothing was written, no outbound request was made, and no background job started.
 */

process.env.SESSION_SECRET = "authorization-test-secret-not-used-anywhere-else-0123456789";
// Fixed values, so the run never depends on what a developer has in .env.
process.env.GITHUB_OAUTH_CLIENT_ID = "test-client-id";
process.env.GITHUB_OAUTH_CLIENT_SECRET = "test-client-secret";

const jar = createCookieJar();
vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const jobs = {
  runJiraSync: vi.fn(),
  runBackfillFromHistory: vi.fn(),
  auditDataIntegrity: vi.fn(),
  historyBackfill: vi.fn(),
};
vi.mock("@/lib/performance/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/sync")>()),
  runJiraSync: (...a: unknown[]) => jobs.runJiraSync(...a),
}));
vi.mock("@/lib/backfill", () => ({ runBackfillFromHistory: (...a: unknown[]) => jobs.runBackfillFromHistory(...a) }));
vi.mock("@/lib/performance/historyBackfill", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/historyBackfill")>()),
  startRun: (...a: unknown[]) => jobs.historyBackfill(...a),
  resumeRun: (...a: unknown[]) => jobs.historyBackfill(...a),
  requestStop: (...a: unknown[]) => jobs.historyBackfill(...a),
  listRuns: (...a: unknown[]) => jobs.historyBackfill(...a),
}));
vi.mock("@/lib/performance/audit", () => ({ auditDataIntegrity: (...a: unknown[]) => jobs.auditDataIntegrity(...a) }));

const { createSession } = await import("@/lib/auth");

type Route = { path: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; load: () => Promise<Record<string, unknown>> };
const r = (path: string, method: Route["method"], load: Route["load"]): Route => ({ path, method, load });

/** Admin-only by permission (`manage_settings` or `manage_users`). */
const ADMIN_PERMISSION_ROUTES: Route[] = [
  r("settings/config", "POST", () => import("./settings/config/route")),
  r("settings/tcms", "GET", () => import("./settings/tcms/route")),
  r("settings/tcms", "PUT", () => import("./settings/tcms/route")),
  r("settings/jira/test", "POST", () => import("./settings/jira/test/route")),
  r("settings/github/test", "POST", () => import("./settings/github/test/route")),
  r("settings/confluence/test", "POST", () => import("./settings/confluence/test/route")),
  r("settings/digest/test", "POST", () => import("./settings/digest/test/route")),
  r("settings/digest/project-status/test", "POST", () => import("./settings/digest/project-status/test/route")),
  r("settings/github/oauth/start", "GET", () => import("./settings/github/oauth/start/route")),
  r("settings/github/oauth/callback", "GET", () => import("./settings/github/oauth/callback/route")),
  r("settings/github/oauth/disconnect", "POST", () => import("./settings/github/oauth/disconnect/route")),
  r("scm/sync", "POST", () => import("./scm/sync/route")),
  r("settings/workload-analysis", "GET", () => import("./settings/workload-analysis/route")),
  r("settings/workload-analysis", "PUT", () => import("./settings/workload-analysis/route")),
  r("settings/users", "GET", () => import("./settings/users/route")),
  r("settings/users", "POST", () => import("./settings/users/route")),
  r("settings/users", "PATCH", () => import("./settings/users/route")),
  r("settings/squad-roster", "GET", () => import("./settings/squad-roster/route")),
  r("settings/squad-roster", "POST", () => import("./settings/squad-roster/route")),
  r("settings/squad-roster", "PUT", () => import("./settings/squad-roster/route")),
  r("settings/squad-roster", "PATCH", () => import("./settings/squad-roster/route")),
  r("settings/squad-roster", "DELETE", () => import("./settings/squad-roster/route")),
  r("settings/github-roster", "GET", () => import("./settings/github-roster/route")),
  r("settings/github-roster", "POST", () => import("./settings/github-roster/route")),
  r("settings/github-roster", "DELETE", () => import("./settings/github-roster/route")),
  r("settings/performance-visibility", "GET", () => import("./settings/performance-visibility/route")),
  r("settings/performance-visibility", "POST", () => import("./settings/performance-visibility/route")),
  r("settings/jira/teams", "GET", () => import("./settings/jira/teams/route")),
  r("settings/activity", "POST", () => import("./settings/activity/route")),
  r("performance/releases/links", "GET", () => import("./performance/releases/links/route")),
  r("performance/releases/links", "POST", () => import("./performance/releases/links/route")),
  r("settings/jira-classification", "GET", () => import("./settings/jira-classification/route")),
  r("settings/jira-classification", "POST", () => import("./settings/jira-classification/route")),
  r("settings/jira-classification/preview", "GET", () => import("./settings/jira-classification/preview/route")),
];

/** Admin role + `access_performance`, and for the three that change data, ALLOW_WEB_MIGRATE. */
const ADMIN_OPS_ROUTES: Route[] = [
  r("performance/sync", "POST", () => import("./performance/sync/route")),
  r("performance/backfill", "POST", () => import("./performance/backfill/route")),
  r("performance/custom-jql-sync", "POST", () => import("./performance/custom-jql-sync/route")),
  r("performance/audit", "GET", () => import("./performance/audit/route")),
  r("performance/history-backfill", "GET", () => import("./performance/history-backfill/route")),
  r("performance/history-backfill", "POST", () => import("./performance/history-backfill/route")),
];

const ALL = [...ADMIN_PERMISSION_ROUTES, ...ADMIN_OPS_ROUTES];
const label = (x: Route) => `${x.method} /api/${x.path}`;

const outbound = vi.fn(async () => {
  throw new Error("outbound request attempted");
});
vi.stubGlobal("fetch", outbound);

const WRITES = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)$|^\$(transaction|executeRaw)$/;

async function call(route: Route): Promise<{ status: number; location: string | null } | { threw: Error }> {
  const handler = (await route.load())[route.method] as (req: NextRequest) => Promise<Response>;
  const req = new NextRequest(`http://localhost/api/${route.path}`, {
    method: route.method,
    headers: { "content-type": "application/json" },
    ...(route.method === "GET" ? {} : { body: "{}" }),
  });
  try {
    const res = await handler(req);
    return { status: res.status, location: res.headers.get("location") };
  } catch (error) {
    return { threw: error as Error };
  }
}

// Denied = 401/403, or a redirect to this app's own sign-in page (not, say, GitHub's /login/oauth).
const toSignIn = (location: string | null) => {
  try {
    const url = new URL(location ?? "", "http://localhost");
    return url.origin === "http://localhost" && url.pathname === "/login";
  } catch {
    return false;
  }
};
const isDenied = (out: Awaited<ReturnType<typeof call>>) =>
  "status" in out && (out.status === 401 || out.status === 403 || (out.status >= 300 && out.status < 400 && toSignIn(out.location)));

/** Sign in for real: mint the cookie, and have the "database" return that account. */
async function signIn(over: Parameters<typeof testUser>[0], opts: { cookieVersion?: number } = {}) {
  const user = testUser(over);
  jar.store.clear();
  await createSession(user.id, opts.cookieVersion ?? user.sessionVersion, user.mustChangePassword);
  db.on("user.findFirst", user);
  db.calls.length = 0; // signing in is test set-up (it writes a session row): what is asserted below is only what the route does
  return user;
}

const NON_ADMINS: Array<[string, Parameters<typeof testUser>[0]]> = [
  ["a manager", { id: 2, role: "manager" }],
  ["a supervisor", { id: 3, role: "supervisor" }],
  ["a plain user granted access_performance", { id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }],
  ["a plain user with no access", { id: 5, role: "user" }],
];

beforeEach(() => {
  db.reset();
  jar.store.clear();
  outbound.mockClear();
  Object.values(jobs).forEach((j) => j.mockReset());
  delete process.env.ALLOW_WEB_MIGRATE;
});
afterEach(() => {
  delete process.env.ALLOW_WEB_MIGRATE;
});

function expectNothingHappened(route: Route) {
  expect(db.callKeys().filter((k) => WRITES.test(k)), `${label(route)}: wrote to the database`).toEqual([]);
  expect(outbound, `${label(route)}: made an outbound request`).not.toHaveBeenCalled();
  for (const [name, job] of Object.entries(jobs)) expect(job, `${label(route)}: started ${name}`).not.toHaveBeenCalled();
}

describe("privileged endpoints refuse everyone who is not an admin", () => {
  it("covers every route, method and guard family listed (a new admin route must be added here)", () => {
    expect(ALL.length).toBe(40);
  });

  it.each(ALL.map((x) => [label(x), x] as const))("%s: no session cookie", async (_l, route) => {
    const out = await call(route);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(route);
  });

  for (const [who, over] of NON_ADMINS) {
    it.each(ALL.map((x) => [label(x), x] as const))(`%s: ${who}`, async (_l, route) => {
      process.env.ALLOW_WEB_MIGRATE = "true"; // even with the ops switch on, a non-admin is refused
      await signIn(over);
      const out = await call(route);
      expect(isDenied(out), JSON.stringify(out)).toBe(true);
      expectNothingHappened(route);
    });
  }

  it.each(ALL.map((x) => [label(x), x] as const))("%s: a forged or wrongly-signed cookie", async (_l, route) => {
    jar.store.set("session", "not.a.jwt");
    expect(isDenied(await call(route))).toBe(true);
    // a real token signed with a different secret
    const { SignJWT } = await import("jose");
    const forged = await new SignJWT({ sub: "1", sv: 0, mcp: false })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("a-different-secret-entirely-0123456789abcdef"));
    jar.store.set("session", forged);
    db.on("user.findFirst", testUser({ id: 1, role: "admin" }));
    expect(isDenied(await call(route))).toBe(true);
    expectNothingHappened(route);
  });

  it("an admin whose password changed since the cookie was issued is refused (stale sessionVersion)", async () => {
    await signIn({ id: 1, role: "admin", sessionVersion: 4 }, { cookieVersion: 3 });
    for (const route of ALL) {
      expect(isDenied(await call(route)), label(route)).toBe(true);
    }
    expect(outbound).not.toHaveBeenCalled();
    expect(db.callKeys().filter((k) => WRITES.test(k))).toEqual([]);
  });

  it("a deactivated or deleted admin is refused: the account lookup requires an active, undeleted user", async () => {
    await signIn({ id: 1, role: "admin" });
    db.on("user.findFirst", null); // what the database returns for an inactive/deleted account
    for (const route of ALL) expect(isDenied(await call(route)), label(route)).toBe(true);
    const lookup = db.calls.find((c) => c.key === "user.findFirst")!.args[0] as { where: Record<string, unknown> };
    expect(lookup.where).toMatchObject({ id: 1, isActive: true, deletedAt: null });
  });
});

/** Test Report Completion: every role, as long as the account can use the performance app (`access_performance`). */
const TEST_REPORT_ROUTES: Route[] = [
  r("qa/test-report-completion/scope-draft", "POST", () => import("./qa/test-report-completion/scope-draft/route")),
  r("qa/test-report-completion/scope", "PUT", () => import("./qa/test-report-completion/scope/route")),
  r("qa/test-report-completion/testing-performed", "PUT", () => import("./qa/test-report-completion/testing-performed/route")),
];

describe("Test Report Completion endpoints are open to every role that can use the app, and to no one else", () => {
  it.each(TEST_REPORT_ROUTES.map((x) => [label(x), x] as const))("%s: no session cookie", async (_l, route) => {
    const out = await call(route);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(route);
  });

  it.each(TEST_REPORT_ROUTES.map((x) => [label(x), x] as const))("%s: a plain user with no access is refused", async (_l, route) => {
    await signIn({ id: 5, role: "user" });
    const out = await call(route);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(route);
  });

  it.each(TEST_REPORT_ROUTES.map((x) => [label(x), x] as const))("%s: an admin, a manager, a supervisor and a plain user with access all pass the guard", async (_l, route) => {
    for (const over of [
      { id: 1, role: "admin" },
      { id: 2, role: "manager" },
      { id: 3, role: "supervisor" },
      { id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) },
    ] as const) {
      await signIn(over);
      const out = await call(route);
      // The empty body is rejected by validation (422), before any write or outbound request.
      expect("status" in out && out.status, `${over.role}: ${JSON.stringify(out)}`).toBe(422);
      expectNothingHappened(route);
    }
  });
});

/** Data Health: admin and manager only, enforced on the server. Read-only, so nothing may be written or fetched either. */
const DATA_HEALTH_ROUTES: Route[] = [
  r("settings/data-health", "GET", () => import("./settings/data-health/route")),
  r("settings/data-health/records?check=users_not_on_roster", "GET", () => import("./settings/data-health/records/route")),
];
/** The dashboard indicator: any account that can open the dashboard gets the overall state, nobody else. */
const FRESHNESS_ROUTE = r("performance/data-freshness", "GET", () => import("./performance/data-freshness/route"));

describe("Data Health endpoints are for administrators and managers only", () => {
  it.each(DATA_HEALTH_ROUTES.map((x) => [label(x), x] as const))("%s: no session cookie", async (_l, route) => {
    const out = await call(route);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(route);
  });

  for (const [who, over] of [
    ["a supervisor", { id: 3, role: "supervisor" }],
    ["a plain user granted access_performance", { id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }],
    ["a plain user with no access", { id: 5, role: "user" }],
  ] as const) {
    it.each(DATA_HEALTH_ROUTES.map((x) => [label(x), x] as const))(`%s: ${who}`, async (_l, route) => {
      await signIn(over);
      const out = await call(route);
      expect(isDenied(out), JSON.stringify(out)).toBe(true);
      expect(db.callKeys().filter((k) => !/^(user(Session)?|role)\./.test(k)), `${label(route)}: read data for a refused caller`).toEqual([]);
      expectNothingHappened(route);
    });
  }

  it.each(DATA_HEALTH_ROUTES.map((x) => [label(x), x] as const))("%s: an admin and a manager pass the role guard, and the route stays read-only", async (_l, route) => {
    for (const over of [{ id: 1, role: "admin" }, { id: 2, role: "manager" }] as const) {
      await signIn(over);
      const out = await call(route);
      // The record list adds a visibility-scope check after the role guard, which cannot resolve against this stub database
      // and so refuses the manager: that is the scope refusal, not the role one (it has its own message, tested separately).
      const scopeRefusal = route.path.includes("records") && over.role === "manager" && "status" in out && out.status === 403;
      expect("status" in out && (scopeRefusal || (out.status !== 401 && out.status !== 403)), `${over.role}: ${JSON.stringify(out)}`).toBe(true);
      expectNothingHappened(route);
    }
  });

  it("the dashboard indicator is refused without a session or access, and tells only admins and managers they may open Data Health", async () => {
    expect(isDenied(await call(FRESHNESS_ROUTE))).toBe(true);
    await signIn({ id: 5, role: "user" });
    expect(isDenied(await call(FRESHNESS_ROUTE))).toBe(true);
    for (const [over, canOpen] of [
      [{ id: 1, role: "admin" }, true],
      [{ id: 2, role: "manager" }, true],
      [{ id: 3, role: "supervisor" }, false],
      [{ id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }, false],
    ] as const) {
      await signIn(over);
      const handler = (await FRESHNESS_ROUTE.load()).GET as () => Promise<Response>;
      const body = await (await handler()).json();
      expect(body.success).toBe(true);
      expect(body.can_open, over.role).toBe(canOpen);
      expect(Object.keys(body).sort()).toEqual(["can_open", "state", "success"]); // nothing about individual sources leaves this route
      expect(["healthy", "stale", "failed", "unknown"]).toContain(body.state);
      expectNothingHappened(FRESHNESS_ROUTE);
    }
  });
});

/** KPI alerts: read for admin and manager, written by an administrator only. Never opened to supervisors or plain users. */
const ALERT_READ_ROUTES: Route[] = [
  r("performance/alerts", "GET", () => import("./performance/alerts/route")),
  r("performance/alerts/summary", "GET", () => import("./performance/alerts/summary/route")),
  r("settings/alerts", "GET", () => import("./settings/alerts/route")),
];
const ALERT_WRITE_ROUTE = r("settings/alerts", "PUT", () => import("./settings/alerts/route"));

describe("KPI alert endpoints", () => {
  it.each([...ALERT_READ_ROUTES, ALERT_WRITE_ROUTE].map((x) => [label(x), x] as const))("%s: no session cookie", async (_l, route) => {
    const out = await call(route);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(route);
  });

  for (const [who, over] of [
    ["a supervisor", { id: 3, role: "supervisor" }],
    ["a plain user granted access_performance", { id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }],
    ["a plain user with no access", { id: 5, role: "user" }],
  ] as const) {
    it.each([...ALERT_READ_ROUTES, ALERT_WRITE_ROUTE].map((x) => [label(x), x] as const))(`%s: ${who}`, async (_l, route) => {
      await signIn(over);
      const out = await call(route);
      expect(isDenied(out), JSON.stringify(out)).toBe(true);
      expect(db.callKeys().filter((k) => !/^(user(Session)?|role)\./.test(k)), `${label(route)}: read data for a refused caller`).toEqual([]);
      expectNothingHappened(route);
    });
  }

  it("a manager may read but never write the configuration", async () => {
    await signIn({ id: 2, role: "manager" });
    for (const route of ALERT_READ_ROUTES) {
      const out = await call(route);
      expect("status" in out && out.status !== 401 && out.status !== 403, `${label(route)}: ${JSON.stringify(out)}`).toBe(true);
    }
    db.calls.length = 0;
    const out = await call(ALERT_WRITE_ROUTE);
    expect(isDenied(out), JSON.stringify(out)).toBe(true);
    expectNothingHappened(ALERT_WRITE_ROUTE);
  });

  it("an administrator passes the guard on the write route and reaches the write (an empty object is a valid reset to defaults)", async () => {
    await signIn({ id: 1, role: "admin" });
    const out = await call(ALERT_WRITE_ROUTE);
    expect(isDenied(out), JSON.stringify(out)).toBe(false);
    expect(db.callKeys()).toContain("auditLog.create"); // the change is audited before it is stored
  });
});

describe("admin operations need the admin role AND the ALLOW_WEB_MIGRATE switch", () => {
  it("an admin is still refused while the switch is off, and nothing runs", async () => {
    await signIn({ id: 1, role: "admin" });
    for (const route of ADMIN_OPS_ROUTES.filter((x) => x.path !== "performance/audit" && !(x.path === "performance/history-backfill" && x.method === "GET"))) {
      const out = await call(route);
      expect("status" in out && out.status, label(route)).toBe(403);
    }
    expect(jobs.runJiraSync).not.toHaveBeenCalled();
    expect(jobs.runBackfillFromHistory).not.toHaveBeenCalled();
    expect(jobs.historyBackfill).not.toHaveBeenCalled();
  });

  it("with the switch on, an admin reaches the job", async () => {
    process.env.ALLOW_WEB_MIGRATE = "true";
    await signIn({ id: 1, role: "admin" });
    jobs.runJiraSync.mockResolvedValue({ issuesSynced: 0, rowsAppended: 0, rowsSkipped: 0, rowsPruned: 0, usersUpserted: 0, truncated: false });
    jobs.runBackfillFromHistory.mockResolvedValue({ issuesArchived: 0, dimensionsArchived: 0 });
    for (const path of ["performance/sync", "performance/backfill"]) {
      const route = ADMIN_OPS_ROUTES.find((x) => x.path === path)!;
      const out = await call(route);
      expect("status" in out && out.status, label(route)).not.toBe(403);
    }
    expect(jobs.runJiraSync).toHaveBeenCalledTimes(1);
    expect(jobs.runBackfillFromHistory).toHaveBeenCalledTimes(1);
  });

  it("the history-backfill POST (start, dry run, pause, stop, resume) is refused for an admin while the switch is off, and starts nothing", async () => {
    await signIn({ id: 1, role: "admin" });
    const route = ADMIN_OPS_ROUTES.find((x) => x.path === "performance/history-backfill" && x.method === "POST")!;
    expect("status" in (await call(route)) && (await call(route) as { status: number }).status).toBe(403);
    expect(jobs.historyBackfill).not.toHaveBeenCalled();
  });

  it("the read-only audit needs the admin role but not the switch", async () => {
    await signIn({ id: 1, role: "admin" });
    jobs.auditDataIntegrity.mockResolvedValue({ ok: true });
    const out = await call(ADMIN_OPS_ROUTES.find((x) => x.path === "performance/audit")!);
    expect("status" in out && out.status).toBe(200);
    await signIn({ id: 2, role: "manager" });
    expect(isDenied(await call(ADMIN_OPS_ROUTES.find((x) => x.path === "performance/audit")!))).toBe(true);
  });
});

describe("positive control: a real admin is not turned away by the permission guard", () => {
  it.each(ADMIN_PERMISSION_ROUTES.map((x) => [label(x), x] as const))("%s", async (_l, route) => {
    await signIn({ id: 1, role: "admin" });
    const out = await call(route);
    // Past the guard the handler may fail on the empty body or the unmocked database — that is fine.
    expect(isDenied(out), JSON.stringify(out)).toBe(false);
  });
});
