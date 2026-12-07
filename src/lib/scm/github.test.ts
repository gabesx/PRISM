import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRepoPullRequestsGraphql, type GithubCreds, type RepoBase } from "./github";

/**
 * Egress audit item 8: the PR GraphQL query used to request `changedFiles`
 * per PR, and the metadata mapping computed `first_reviewer` — neither read
 * anywhere downstream (confirmed by grep across the consumers: events.ts,
 * scmDashboard.ts, scmPersonTrends.ts, personPage.ts). Pins that the query
 * no longer asks for it and the persisted metadata no longer carries it.
 */

const CREDS: GithubCreds = { apiUrl: "https://api.github.com", org: "acme", token: "tok" };
const BASE: RepoBase = {
  provider: "github",
  repositoryExternalId: "1",
  repositoryFullName: "acme/web",
  repositoryWebUrl: null,
  repositoryDefaultBranch: null,
  repositoryArchived: false,
};

const graphqlResponse = (nodes: unknown[]) => ({
  ok: true,
  json: async () => ({
    data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes } } },
  }),
});

const PR_NODE = {
  databaseId: 1,
  number: 42,
  title: "Fix rounding",
  url: "https://github.com/acme/web/pull/42",
  state: "MERGED",
  createdAt: "2026-07-01T00:00:00Z",
  mergedAt: "2026-07-02T00:00:00Z",
  updatedAt: "2026-07-02T00:00:00Z",
  additions: 10,
  deletions: 2,
  changedFiles: 999, // GitHub may still send it even though we stopped asking — must not resurrect it
  author: { login: "alice" },
  reviews: { nodes: [{ author: { login: "bob" }, submittedAt: "2026-07-01T12:00:00Z" }] },
  comments: { nodes: [] },
};

describe("fetchRepoPullRequestsGraphql", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(graphqlResponse([PR_NODE]));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("does not request changedFiles in the GraphQL query", async () => {
    await fetchRepoPullRequestsGraphql(CREDS, "acme", "web", BASE, 0, Date.now());

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.query).not.toContain("changedFiles");
    // sanity: still requesting the fields that ARE used
    expect(body.query).toContain("additions deletions");
    expect(body.query).toContain("reviews(first:50)");
  });

  it("does not persist changed_files or first_reviewer in event metadata", async () => {
    const { events } = await fetchRepoPullRequestsGraphql(
      CREDS,
      "acme",
      "web",
      BASE,
      Date.parse("2026-07-01T00:00:00Z"),
      Date.parse("2026-07-03T00:00:00Z")
    );

    expect(events).toHaveLength(1);
    const metadata = events[0].metadata as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("changed_files");
    expect(metadata).not.toHaveProperty("first_reviewer");
    // fields that ARE still used stay present
    expect(metadata).toMatchObject({ additions: 10, deletions: 2, first_review_at: "2026-07-01T12:00:00Z" });
    expect(metadata.reviewers).toEqual(["bob"]);
  });
});
