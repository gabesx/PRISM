import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

/**
 * Egress audit follow-up: Team/Trends/People used to hit live Confluence CQL
 * on every cache miss. These cover the persisted-snapshot replacement —
 * syncConfluenceActivity (the daily writer) and the three load* readers.
 */

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const setSetting = vi.fn();
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(),
  setSetting: (...args: unknown[]) => setSetting(...args),
}));

const jiraFetch = vi.fn();
vi.mock("./jira", () => ({ jiraFetch: (...args: unknown[]) => jiraFetch(...args) }));

const {
  loadConfluenceActivityCounts,
  loadConfluencePersonPageList,
  loadConfluencePersonBuckets,
  syncConfluenceActivity,
} = await import("./confluence");

const CREDS = { url: "https://acme.atlassian.net", email: "bot@acme.io", token: "tok" };

beforeEach(() => {
  db.reset();
  setSetting.mockReset();
  jiraFetch.mockReset();
});

describe("loadConfluenceActivityCounts", () => {
  it("maps groupBy rows to per-account created/updated counts", async () => {
    db.on("confluencePageActivity.groupBy", (args: { by: string[] }) =>
      args.by[0] === "creatorAccountId"
        ? [{ creatorAccountId: "acc-a", _count: { _all: 3 } }]
        : [{ lastUpdaterAccountId: "acc-b", _count: { _all: 5 } }]
    );

    const counts = await loadConfluenceActivityCounts("2026-08-01", "2026-08-31");

    expect(counts.get("acc-a")).toEqual({ created: 3, updated: 0 });
    expect(counts.get("acc-b")).toEqual({ created: 0, updated: 5 });
  });
});

describe("loadConfluencePersonPageList", () => {
  it("builds full URLs from the stored relative webui and sorts most-recent-first", async () => {
    db.on("confluencePageActivity.findMany", (args: { where: { creatorAccountId?: string } }) =>
      args.where.creatorAccountId
        ? [
            { pageId: "1", title: "Old", webui: "/spaces/ENG/pages/1", pageCreatedAt: new Date("2026-08-01") },
            { pageId: "2", title: "New", webui: "/spaces/ENG/pages/2", pageCreatedAt: new Date("2026-08-15") },
          ]
        : []
    );

    const lists = await loadConfluencePersonPageList("2026-08-01", "2026-08-31", "acc-a", CREDS.url);

    expect(lists.created.map((p) => p.id)).toEqual(["2", "1"]); // most recent first
    expect(lists.created[0].webui).toBe("https://acme.atlassian.net/wiki/spaces/ENG/pages/2");
    expect(lists.updated).toEqual([]);
  });
});

describe("loadConfluencePersonBuckets", () => {
  it("buckets by account and respects visibleAccountIds", async () => {
    db.on("confluencePageActivity.findMany", (args: { where: { creatorAccountId?: unknown } }) =>
      "creatorAccountId" in args.where
        ? [
            { pageId: "1", title: "A", webui: null, creatorAccountId: "acc-a", pageCreatedAt: new Date("2026-08-05") },
            { pageId: "2", title: "B", webui: null, creatorAccountId: "acc-hidden", pageCreatedAt: new Date("2026-08-06") },
          ]
        : []
    );

    const { byAccount } = await loadConfluencePersonBuckets(
      "2026-08-01",
      "2026-08-31",
      "week",
      new Set(["acc-a"])
    );

    expect(byAccount.has("acc-a")).toBe(true);
    expect(byAccount.has("acc-hidden")).toBe(false);
  });

  it("includes every account when visibleAccountIds is null", async () => {
    db.on("confluencePageActivity.findMany", (args: { where: { creatorAccountId?: unknown } }) =>
      "creatorAccountId" in args.where
        ? [{ pageId: "1", title: "A", webui: null, creatorAccountId: "acc-a", pageCreatedAt: new Date("2026-08-05") }]
        : []
    );

    const { byAccount } = await loadConfluencePersonBuckets("2026-08-01", "2026-08-31", "week", null);

    expect(byAccount.has("acc-a")).toBe(true);
  });
});

describe("syncConfluenceActivity", () => {
  const searchResponse = (results: unknown[]) => ({
    ok: true,
    json: async () => ({ results, _links: {} }),
  });

  it("scans all pages on first run (no lastSyncAt) and upserts each by pageId", async () => {
    jiraFetch.mockResolvedValue(
      searchResponse([
        {
          id: "1",
          title: "Runbook",
          history: { createdDate: "2026-08-01T00:00:00Z", createdBy: { accountId: "acc-a" } },
          version: { when: "2026-08-02T00:00:00Z", by: { accountId: "acc-b" } },
          _links: { webui: "/spaces/ENG/pages/1" },
        },
      ])
    );
    db.on("confluencePageActivity.upsert", {});

    const result = await syncConfluenceActivity(CREDS, null);

    expect(result).toEqual({ scanned: 1, upserted: 1, truncated: false });
    const call = jiraFetch.mock.calls[0];
    const cql = new URLSearchParams(String(call[1]).split("?")[1]).get("cql") ?? "";
    expect(cql).toContain("type = page");
    // No date filter on a first sync — but it's still ordered newest-first,
    // so truncation (CONFLUENCE_MAX_PAGES) drops the oldest pages, not an
    // arbitrary mix that can starve out recent activity.
    expect(cql).not.toContain("lastmodified >=");
    expect(cql).toContain("order by lastmodified desc");
    const upsertCall = db.calls.find((c) => c.key === "confluencePageActivity.upsert");
    expect(upsertCall?.args[0]).toMatchObject({ where: { pageId: "1" } });
    expect(setSetting).toHaveBeenCalledWith("confluence.last_sync_at", expect.any(String));
  });

  it("scopes the scan to lastmodified since the last sync (minus overlap) on incremental runs", async () => {
    jiraFetch.mockResolvedValue(searchResponse([]));

    await syncConfluenceActivity(CREDS, "2026-08-10T00:00:00.000Z");

    const call = jiraFetch.mock.calls[0];
    const cql = new URLSearchParams(String(call[1]).split("?")[1]).get("cql") ?? "";
    expect(cql).toContain("lastmodified >=");
    // 15-minute overlap behind the last sync instant
    expect(cql).toContain("2026-08-09 23:45");
  });
});
