import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/**
 * Egress audit item 7: unlike the other three changelog-walking routes
 * (People BFF, user-detail, status-log), this route ran the Jira changelog
 * fan-out (up to CHANGELOG_ISSUE_CAP issues) on *every* request — no outer
 * cache at all. These pin that the fan-out now only runs on a cache miss.
 */

const db = createPrismaMock();
let actorContext: ActorContext;

vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({
  getSetting: async (key: string) => (key === "jira.url" ? "https://acme.atlassian.net" : undefined),
  getCacheVersion: async () => 1,
}));
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/visibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/visibility")>()),
  isSelfJiraUser: async () => false,
}));

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

const getJiraCreds = vi.fn();
const resolveChangelogDurations = vi.fn();
vi.mock("@/lib/performance/jira", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/jira")>()),
  getJiraCreds: (...args: unknown[]) => getJiraCreds(...args),
  resolveChangelogDurations: (...args: unknown[]) => resolveChangelogDurations(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Engineer" });

function actorWithScope(cacheMinutesUserDetail: number): ActorContext {
  return {
    cfg: testCfg({ useJiraChangelogInProgress: true, cacheMinutesUserDetail }),
    jiraUsers: [ALICE],
    roster: testRoster({ 1: "Backend" }),
    visibleIds: null,
  };
}

// `cached()`'s L1 memory map is a module-level singleton that outlives any
// one `it()` block, so each test below uses its own date range no other
// test touches — reusing a range would silently read as "shared/cached"
// because a prior test already populated it, not because this call did.
const call = (range: string, extra = "") =>
  GET(new NextRequest(`http://localhost/api/performance/reported-detail?${range}&user_id=1${extra}`));

beforeEach(() => {
  db.reset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [testIssue({ issueKey: "AF-1", typeName: "Bug", reporterName: "Alice", assigneeId: 1 })],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-01",
    },
  });
  getJiraCreds.mockReset();
  getJiraCreds.mockResolvedValue({ url: "https://acme.atlassian.net", email: "bot@acme.io", token: "tok" });
  resolveChangelogDurations.mockReset();
  resolveChangelogDurations.mockResolvedValue(new Map());
});

describe("GET /api/performance/reported-detail — changelog caching", () => {
  it("runs the changelog fan-out once, then serves the second request from cache", async () => {
    actorContext = actorWithScope(15); // real TTL — the fixture default (0) would disable caching
    const range = "start_date=2026-07-01&end_date=2026-07-31";
    await call(range);
    await call(range);

    expect(resolveChangelogDurations).toHaveBeenCalledTimes(1);
  });

  it("re-runs the fan-out when refresh=true", async () => {
    actorContext = actorWithScope(15);
    const range = "start_date=2026-08-01&end_date=2026-08-31";
    await call(range);
    await call(range, "&refresh=true");

    expect(resolveChangelogDurations).toHaveBeenCalledTimes(2);
  });

  it("does not rebuild when attribution=auto is passed — auto is the default", async () => {
    actorContext = actorWithScope(15);
    const range = "start_date=2026-09-01&end_date=2026-09-30";
    await call(range);
    await call(range, "&attribution=auto");

    expect(resolveChangelogDurations).toHaveBeenCalledTimes(1);
  });
});
