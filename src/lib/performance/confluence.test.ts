import { describe, expect, it } from "vitest";
import {
  aggregateConfluenceCounts,
  attachConfluenceCounts,
  buildConfluenceCql,
  CONFLUENCE_PAGE_SIZE,
  confluenceNextPath,
  confluenceSearchFirstPath,
  parseConfluenceSearchPage,
  type ConfluencePageHit,
  type ConfluenceSearchJson,
} from "@/lib/performance/confluence";
import { testRow } from "@/lib/performance/test-fixtures";

describe("buildConfluenceCql", () => {
  it("builds created and lastmodified range queries for pages", () => {
    expect(buildConfluenceCql("created", "2026-01-01", "2026-01-31")).toBe(
      'type = page AND created >= "2026-01-01" AND created <= "2026-01-31 23:59"'
    );
    expect(buildConfluenceCql("lastmodified", "2026-01-01", "2026-01-31")).toBe(
      'type = page AND lastmodified >= "2026-01-01" AND lastmodified <= "2026-01-31 23:59"'
    );
  });

  it("closes the end bound at 23:59 so the last day is included", () => {
    // a bare end date means midnight in CQL, which drops that whole day
    for (const kind of ["created", "lastmodified"] as const) {
      expect(buildConfluenceCql(kind, "2026-03-01", "2026-03-01")).toContain('<= "2026-03-01 23:59"');
    }
  });
});

describe("confluenceSearchFirstPath", () => {
  it("requests the wiki search endpoint with limit and expands, and no start offset", () => {
    const path = confluenceSearchFirstPath('type = page AND created >= "2026-01-01"');
    expect(path.startsWith("/wiki/rest/api/content/search?")).toBe(true);
    const qs = new URLSearchParams(path.split("?")[1]);
    expect(qs.get("cql")).toBe('type = page AND created >= "2026-01-01"');
    expect(qs.get("limit")).toBe(String(CONFLUENCE_PAGE_SIZE));
    expect(qs.get("expand")).toBe("history.createdBy,history.lastUpdated,version");
    expect(qs.has("start")).toBe(false);
  });
});

describe("confluenceNextPath", () => {
  it("prefixes relative next links with the wiki context", () => {
    expect(
      confluenceNextPath({ _links: { next: "/rest/api/content/search?cql=x&cursor=abc" } })
    ).toBe("/wiki/rest/api/content/search?cql=x&cursor=abc");
  });

  it("leaves an already-prefixed next link alone", () => {
    expect(confluenceNextPath({ _links: { next: "/wiki/rest/api/content/search?cursor=abc" } })).toBe(
      "/wiki/rest/api/content/search?cursor=abc"
    );
  });

  it("reduces absolute next links to path + query", () => {
    expect(
      confluenceNextPath({
        _links: { next: "https://site.atlassian.net/wiki/rest/api/content/search?cursor=abc" },
      })
    ).toBe("/wiki/rest/api/content/search?cursor=abc");
  });

  it("returns null when there is no next page", () => {
    expect(confluenceNextPath({ results: [], _links: {} })).toBeNull();
    expect(confluenceNextPath({ results: [] })).toBeNull();
  });
});

describe("aggregateConfluenceCounts", () => {
  it("counts distinct pages per creator and last updater", () => {
    const created: ConfluencePageHit[] = [
      { id: "1", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-a" },
      { id: "2", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" },
      { id: "3", creatorAccountId: null, lastUpdaterAccountId: null },
    ];
    const updated: ConfluencePageHit[] = [
      { id: "10", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" },
      { id: "11", creatorAccountId: "acc-b", lastUpdaterAccountId: "acc-b" },
      { id: "10", creatorAccountId: "acc-a", lastUpdaterAccountId: "acc-b" }, // dup id ignored
    ];
    const map = aggregateConfluenceCounts(created, updated);
    expect(map.get("acc-a")).toEqual({ created: 2, updated: 0 });
    expect(map.get("acc-b")).toEqual({ created: 0, updated: 2 });
  });
});

describe("parseConfluenceSearchPage", () => {
  it("extracts id, creator, and last updater account ids from expand payloads", () => {
    const json: ConfluenceSearchJson = {
      results: [
        {
          id: "111",
          title: "Runbook",
          history: {
            createdDate: "2026-08-05T10:00:00.000Z",
            createdBy: { accountId: "acc-create" },
            lastUpdated: { by: { accountId: "acc-update" } },
          },
          version: { when: "2026-08-06T12:00:00.000Z", by: { accountId: "acc-version" } },
          _links: { webui: "/spaces/ENG/pages/111/Runbook" },
        },
      ],
      size: 1,
      limit: 50,
      start: 0,
    };
    const hits = parseConfluenceSearchPage(json);
    expect(hits).toEqual([
      {
        id: "111",
        title: "Runbook",
        webui: "/spaces/ENG/pages/111/Runbook",
        creatorAccountId: "acc-create",
        // prefer version.by, fall back to history.lastUpdated.by
        lastUpdaterAccountId: "acc-version",
        createdDate: "2026-08-05T10:00:00.000Z",
        updatedWhen: "2026-08-06T12:00:00.000Z",
      },
    ]);
  });
});

describe("attachConfluenceCounts", () => {
  it("merges by display_id (jira account id) and defaults missing to 0", () => {
    const rows = [
      testRow({ user_id: 1, display_id: "acc-a", name: "Alice" }),
      testRow({ user_id: 2, display_id: "acc-z", name: "Zoe" }),
      testRow({ user_id: 3, display_id: null, name: "NoId" }),
    ];
    const counts = new Map([
      ["acc-a", { created: 3, updated: 5 }],
      ["acc-orphan", { created: 9, updated: 9 }],
    ]);
    const out = attachConfluenceCounts(rows, counts);
    expect(out[0]).toMatchObject({ confluence_created: 3, confluence_updated: 5 });
    expect(out[1]).toMatchObject({ confluence_created: 0, confluence_updated: 0 });
    expect(out[2]).toMatchObject({ confluence_created: 0, confluence_updated: 0 });
  });
});
