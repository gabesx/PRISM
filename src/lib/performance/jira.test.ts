import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/settings", () => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
  getSetting: vi.fn(),
}));

const { fetchJqlApproximateCount, fetchRawJqlPage } = await import("./jira");

const CREDS = { url: "https://example.atlassian.net", email: "a@b.com", token: "t" };

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("fetchRawJqlPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the caller's JQL verbatim, with issuelinks in the requested fields", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({ issues: [], nextPageToken: null })
    );

    await fetchRawJqlPage(CREDS, 'project = "X" AND updated >= -1h', { maxResults: 250, pageToken: null });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    const body = JSON.parse(init!.body as string);
    expect(body.jql).toBe('project = "X" AND updated >= -1h');
    expect(body.maxResults).toBe(250);
    expect(body.fields).toContain("issuelinks");
    expect(body.nextPageToken).toBeUndefined();
  });

  it("passes the page token through when resuming", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({ issues: [], nextPageToken: null })
    );

    await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: "cursor-123" });

    const [, init] = fetchSpy.mock.calls[0];
    const body = JSON.parse(init!.body as string);
    expect(body.nextPageToken).toBe("cursor-123");
  });

  it("maps returned issues and the next page token", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({
        issues: [{ key: "ABC-1", fields: { summary: "Hello", status: { name: "Open" } } }],
        nextPageToken: "next-token",
      })
    );

    const page = await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null });

    expect(page.nextPageToken).toBe("next-token");
    expect(page.issues).toHaveLength(1);
    expect(page.issues[0].key).toBe("ABC-1");
    expect(page.issues[0].summary).toBe("Hello");
  });

  it("throws with the response body on a non-ok response", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ errorMessages: ["bad jql"] }, false, 400));

    await expect(
      fetchRawJqlPage(CREDS, "not valid jql", { maxResults: 100, pageToken: null })
    ).rejects.toThrow(/Jira search failed \(400\)/);
  });
});

describe("fetchJqlApproximateCount", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the count on success", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ count: 42 }));

    await expect(fetchJqlApproximateCount(CREDS, "project = X")).resolves.toBe(42);
  });

  it("degrades to null on a non-ok response rather than throwing", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({}, false, 404));

    await expect(fetchJqlApproximateCount(CREDS, "project = X")).resolves.toBeNull();
  });

  it("degrades to null on a network error rather than throwing", async () => {
    // jiraFetch retries transient network errors with backoff (MAX_FETCH_RETRIES),
    // so a persistently-rejecting fetch takes a few real seconds to exhaust.
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("network down"));

    await expect(fetchJqlApproximateCount(CREDS, "project = X")).resolves.toBeNull();
  }, 15000);
});

describe("sprint and version metadata parsing (Stage 3A)", () => {
  it("reads full sprint objects: ids, board, state, goal and UTC dates", async () => {
    const { parseSprintMeta } = await import("./jira");
    const closed = { id: 5044, name: "2026 OD Sprint 3", state: "closed", boardId: 541, goal: "  Ship it ", startDate: "2026-01-26T10:02:08.000Z", endDate: "2026-02-09T10:02:42.000Z", completeDate: "2026-02-09T09:48:53.973Z" };
    expect(parseSprintMeta([closed])).toEqual([
      { id: 5044, name: "2026 OD Sprint 3", state: "closed", boardId: 541, goal: "Ship it", startDate: "2026-01-26T10:02:08.000Z", endDate: "2026-02-09T10:02:42.000Z", completeDate: "2026-02-09T09:48:53.973Z" },
    ]);
  });
  it("a future sprint has no dates and an empty goal becomes null", async () => {
    const { parseSprintMeta } = await import("./jira");
    expect(parseSprintMeta([{ id: 5010, name: "Parking Lot", state: "future", boardId: 541, goal: "" }])).toEqual([
      { id: 5010, name: "Parking Lot", state: "future", boardId: 541, goal: null, startDate: null, endDate: null, completeDate: null },
    ]);
  });
  it("normalises offsets to UTC, tolerates string ids and originBoardId, and treats unusable dates as missing", async () => {
    const { parseSprintMeta } = await import("./jira");
    const [s] = parseSprintMeta([{ id: "77", name: "S", state: "ACTIVE", originBoardId: 9, startDate: "2026-02-09T15:43:56.058+0700", endDate: "not a date", completeDate: 12 }]);
    expect(s).toMatchObject({ id: 77, state: "active", boardId: 9, startDate: "2026-02-09T08:43:56.058Z", endDate: null, completeDate: null });
  });
  it("skips entries that cannot become a row: legacy strings, no id, no name, an unknown state, a repeat of the same id", async () => {
    const { parseSprintMeta } = await import("./jira");
    const out = parseSprintMeta(["com.atlassian...Sprint@1[id=5]", null, 4, { name: "x", state: "closed" }, { id: 1, state: "closed" }, { id: 2, name: "x", state: "weird" }, { id: -3, name: "x", state: "closed" }, { id: 9, name: "A", state: "closed" }, { id: 9, name: "A again", state: "closed" }]);
    expect(out.map((s) => s.id)).toEqual([9]);
    expect(out[0].name).toBe("A");
  });
  it("anything that is not an array gives nothing", async () => {
    const { parseSprintMeta, parseFixVersions, parseProjectVersions } = await import("./jira");
    for (const v of [null, undefined, {}, "x", 5]) {
      expect(parseSprintMeta(v)).toEqual([]);
      expect(parseFixVersions(v)).toEqual([]);
      expect(parseProjectVersions(v)).toEqual([]);
    }
  });
  it("reads fixVersions entries: id, name, released, archived and a calendar release date", async () => {
    const { parseFixVersions } = await import("./jira");
    expect(parseFixVersions([{ id: "12364", name: "2.1", released: true, archived: false, releaseDate: "2025-12-31" }, { id: "1", name: "x" }, { name: "no id" }, { id: "9", name: "" }])).toEqual([
      { id: 12364, name: "2.1", released: true, archived: false, releaseDate: "2025-12-31" },
      { id: 1, name: "x", released: false, archived: false, releaseDate: null },
    ]);
  });
  it("reads the project versions endpoint: project id and start date as well", async () => {
    const { parseProjectVersions } = await import("./jira");
    const [v] = parseProjectVersions([{ id: "12364", name: "2.1", archived: false, released: true, startDate: "2025-12-29", releaseDate: "2025-12-31", projectId: 10438 }]);
    expect(v).toEqual({ id: 12364, name: "2.1", released: true, archived: false, releaseDate: "2025-12-31", projectId: 10438, startDate: "2025-12-29" });
  });
});

describe("requested fields stay exactly as they were unless extras are asked for", () => {
  beforeEach(() => vi.restoreAllMocks());
  const body = (spy: ReturnType<typeof vi.spyOn>) => JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string);
  it("a page fetch without extras asks for the same fields as before, and never for fixVersions", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ issues: [], nextPageToken: null }));
    await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null });
    const plain = body(spy).fields as string[];
    expect(plain).not.toContain("fixVersions");
    spy.mockClear();
    await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null, extraFields: [] });
    expect(body(spy).fields).toEqual(plain);
  });
  it("with the extra field it adds fixVersions once and changes nothing else", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ issues: [], nextPageToken: null }));
    await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null });
    const plain = body(spy).fields as string[];
    spy.mockClear();
    await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null, extraFields: ["fixVersions", "fixVersions"] });
    expect(body(spy).fields).toEqual([...plain, "fixVersions"]);
  });
  it("a search result is mapped with the Jira issue id and the sprint objects, from the response it already receives", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({
        issues: [{ id: "10438", key: "OD-1", fields: { summary: "s", status: { name: "Done" }, customfield_10020: [{ id: 1, name: "S1", state: "closed", boardId: 5 }], fixVersions: [{ id: "7", name: "v7" }] } }],
        nextPageToken: null,
      })
    );
    const { issues } = await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null });
    expect(issues[0]).toMatchObject({ key: "OD-1", jiraIssueId: "10438", sprints: ["S1"] });
    expect(issues[0].sprintMeta).toEqual([{ id: 1, name: "S1", state: "closed", boardId: 5, goal: null, startDate: null, endDate: null, completeDate: null }]);
    expect(issues[0].fixVersions).toEqual([{ id: 7, name: "v7", released: false, archived: false, releaseDate: null }]);
  });
  it("an id that is not a numeric string is not trusted", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ issues: [{ id: 5, key: "OD-1", fields: {} }, { key: "OD-2", fields: {} }, { id: "abc", key: "OD-3", fields: {} }], nextPageToken: null }));
    const { issues } = await fetchRawJqlPage(CREDS, "project = X", { maxResults: 100, pageToken: null });
    expect(issues.map((i) => i.jiraIssueId)).toEqual([null, null, null]);
  });
});
