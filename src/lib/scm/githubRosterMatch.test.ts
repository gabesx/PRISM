import { describe, expect, it } from "vitest";
import {
  buildGithubRosterMatchResult,
  normalizeEmail,
} from "@/lib/scm/githubRosterMatch";

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Emile@Allofresh.id ")).toBe("emile@allofresh.id");
  });
  it("returns null for blank", () => {
    expect(normalizeEmail("  ")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe("buildGithubRosterMatchResult", () => {
  const roster = [
    { id: 1, name: "Emile", email: "emile@allofresh.id", githubLogin: null, githubUserId: null },
    { id: 2, name: "No Email", email: null, githubLogin: null, githubUserId: null },
    { id: 3, name: "Linked", email: "linked@allofresh.id", githubLogin: "linked-gh", githubUserId: "99" },
  ];

  it("suggests a unique email match", () => {
    const result = buildGithubRosterMatchResult(roster, [
      { login: "emile", userId: "1", email: "Emile@Allofresh.id", source: "org" },
    ]);
    expect(result.suggestions).toEqual([
      {
        rosterMemberId: 1,
        rosterName: "Emile",
        rosterEmail: "emile@allofresh.id",
        githubLogin: "emile",
        githubUserId: "1",
        githubEmail: "emile@allofresh.id",
        source: "org",
      },
    ]);
  });

  it("prefers org identity over commit for same login", () => {
    const result = buildGithubRosterMatchResult(
      [roster[0]],
      [
        { login: "emile", userId: null, email: "emile@allofresh.id", source: "commit" },
        { login: "Emile", userId: "1", email: "emile@allofresh.id", source: "org" },
      ]
    );
    expect(result.suggestions[0]?.source).toBe("org");
    expect(result.suggestions[0]?.githubUserId).toBe("1");
    expect(result.suggestions[0]?.githubLogin).toBe("Emile");
  });

  it("does not suggest an already-linked member with a matching email", () => {
    const result = buildGithubRosterMatchResult([roster[2]], [
      {
        login: "linked-gh",
        userId: "99",
        email: "linked@allofresh.id",
        source: "org",
      },
    ]);

    expect(result.suggestions).toEqual([]);
    expect(result.linked.map((member) => member.id)).toEqual([3]);
  });

  it("treats GitHub logins case-insensitively when detecting linked conflicts", () => {
    const result = buildGithubRosterMatchResult(
      [
        { id: 1, name: "Existing", email: "existing@allofresh.id", githubLogin: "Gh-User", githubUserId: "1" },
        { id: 2, name: "Candidate", email: "candidate@allofresh.id", githubLogin: null, githubUserId: null },
      ],
      [
        {
          login: "gh-user",
          userId: "1",
          email: "candidate@allofresh.id",
          source: "org",
        },
      ]
    );

    expect(result.suggestions).toEqual([]);
    expect(result.conflicts).toContainEqual({
      kind: "github_already_linked",
      githubLogin: "gh-user",
      rosterMemberIds: [1],
    });
  });

  it("keeps distinct commit emails for the same login", () => {
    const result = buildGithubRosterMatchResult(
      [{ id: 1, name: "Emile", email: "emile@allofresh.id", githubLogin: null, githubUserId: null }],
      [
        { login: "emile", userId: null, email: "personal@example.com", source: "commit" },
        { login: "emile", userId: null, email: "emile@allofresh.id", source: "commit" },
      ]
    );

    expect(result.suggestions.map((suggestion) => suggestion.githubEmail)).toEqual([
      "emile@allofresh.id",
    ]);
  });

  it("flags duplicate roster emails as conflicts", () => {
    const dup = [
      { id: 1, name: "A", email: "same@x.id", githubLogin: null, githubUserId: null },
      { id: 2, name: "B", email: "same@x.id", githubLogin: null, githubUserId: null },
    ];
    const result = buildGithubRosterMatchResult(dup, [
      { login: "same", userId: "2", email: "same@x.id", source: "org" },
    ]);
    expect(result.suggestions).toEqual([]);
    expect(result.conflicts.some((c) => c.kind === "duplicate_roster_email")).toBe(true);
  });

  it("lists unmatched GitHub identities with no roster match", () => {
    const result = buildGithubRosterMatchResult([roster[0]], [
      { login: "unmatched", userId: "12", email: "unmatched@allofresh.id", source: "org" },
    ]);

    expect(result.unmatchedGithub).toEqual([
      { login: "unmatched", userId: "12", email: "unmatched@allofresh.id", source: "org" },
    ]);
  });

  it("de-dupes unmatched identities to one entry per login", () => {
    // Same login under two different emails must collapse to a single unmatched
    // row, so the UI never renders two children with the same React key.
    const result = buildGithubRosterMatchResult([roster[0]], [
      { login: "ghost", userId: "7", email: "ghost@personal.com", source: "org" },
      { login: "ghost", userId: null, email: "ghost@commit.example", source: "commit" },
    ]);

    expect(result.unmatchedGithub.map((identity) => identity.login)).toEqual(["ghost"]);
  });

  it("lists org members without email as unmatched (login-only)", () => {
    const result = buildGithubRosterMatchResult([roster[0]], [
      { login: "no-email-dev", userId: "55", email: null, source: "org" },
    ]);

    expect(result.suggestions).toEqual([]);
    expect(result.unmatchedGithub).toEqual([
      { login: "no-email-dev", userId: "55", email: null, source: "org" },
    ]);
  });

  it("drops no-email org row when the same login already has an emailed identity", () => {
    const result = buildGithubRosterMatchResult([roster[0]], [
      { login: "emile", userId: "1", email: null, source: "org" },
      { login: "emile", userId: "1", email: "emile@allofresh.id", source: "org" },
    ]);

    expect(result.unmatchedGithub).toEqual([]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]?.githubEmail).toBe("emile@allofresh.id");
  });

  it("lists linked and unmatched roster without email", () => {
    const result = buildGithubRosterMatchResult(roster, []);
    expect(result.linked.map((r) => r.id)).toEqual([3]);
    expect(result.unmatchedRoster.map((r) => r.id).sort()).toEqual([1, 2]);
  });
});
