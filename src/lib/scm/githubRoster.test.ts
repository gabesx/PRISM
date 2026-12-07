import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchGithubOrgMemberIdentities,
  humanizeGithubRosterWarning,
  rosterCoverage,
} from "@/lib/scm/githubRoster";

describe("humanizeGithubRosterWarning", () => {
  it("explains missing read:org on PAT", () => {
    const raw =
      '{"errors":[{"message":"Resource not accessible by personal access token","path":["organization","membersWithRole"]}]}';
    expect(humanizeGithubRosterWarning(raw, 200)).toContain("read:org");
    expect(humanizeGithubRosterWarning(raw, 200)).toContain("manually");
  });
});

describe("fetchGithubOrgMemberIdentities", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the first verified-domain email over the public profile email", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            organization: {
              membersWithRole: {
                nodes: [
                  {
                    login: "emile",
                    databaseId: 42,
                    email: "public@example.com",
                    organizationVerifiedDomainEmails: ["verified@example.com"],
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchGithubOrgMemberIdentities({
        apiUrl: "https://api.github.com",
        org: "allofresh",
        token: "token",
      })
    ).resolves.toEqual({
      identities: [
        {
          login: "emile",
          userId: "42",
          email: "verified@example.com",
          source: "org",
        },
      ],
      warning: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/graphql",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer token" }),
      })
    );
  });

  it("keeps org members even when GitHub exposes no email", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            organization: {
              membersWithRole: {
                nodes: [
                  {
                    login: "hidden",
                    databaseId: 7,
                    email: null,
                    organizationVerifiedDomainEmails: [],
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchGithubOrgMemberIdentities({
        apiUrl: "https://api.github.com",
        org: "allofresh",
        token: "token",
      })
    ).resolves.toEqual({
      identities: [
        {
          login: "hidden",
          userId: "7",
          email: null,
          source: "org",
        },
      ],
      warning: null,
    });
  });
});

const member = (githubLogin: string | null, email: string | null) => ({ githubLogin, email });

describe("rosterCoverage", () => {
  it("splits the roster into linked, unmatched, and no-email", () => {
    const out = rosterCoverage([
      member("ada", "ada@allofresh.id"),
      member("budi", null), // linked without an email — still linked
      member(null, "citra@allofresh.id"),
      member(null, null),
      member(null, "   "), // blank email cannot be matched on
    ]);
    expect(out).toEqual({ total: 5, linked: 2, unmatched: 1, no_email: 2, percent: 40 });
  });

  it("keeps the three groups summing to the total", () => {
    const out = rosterCoverage([
      member("ada", "ada@x.id"),
      member(null, "b@x.id"),
      member(null, null),
    ]);
    expect(out.linked + out.unmatched + out.no_email).toBe(out.total);
  });

  it("reports zero rather than dividing by an empty roster", () => {
    expect(rosterCoverage([])).toEqual({ total: 0, linked: 0, unmatched: 0, no_email: 0, percent: 0 });
  });

  it("rounds the percentage", () => {
    expect(rosterCoverage([member("a", "a@x.id"), member(null, "b@x.id"), member(null, "c@x.id")]).percent).toBe(33);
  });
});
