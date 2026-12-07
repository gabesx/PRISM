import { describe, expect, it } from "vitest";
import { authorInScope, normalizeGithubLogin, scmScopeFor } from "./scmScope";

type Member = { id: number; name: string; division: string; githubLogin: string | null };

const MEMBERS: Member[] = [
  { id: 1, name: "Ari", division: "Backend", githubLogin: "ari" },
  { id: 2, name: "Bima", division: "Backend", githubLogin: "Bima" }, // mixed case on purpose
  { id: 3, name: "Citra", division: "QA", githubLogin: null }, // roster row, never linked
  { id: 4, name: "Dewi", division: "Frontend", githubLogin: "dewi" },
];

// jira_user id → roster member id, as loadRosterContext builds it.
const MEMBER_ID_OF = new Map<number, number>([
  [101, 1],
  [102, 2],
  [103, 3],
  [104, 4],
]);

describe("normalizeGithubLogin", () => {
  it("lowercases and trims, and treats blank as unlinked", () => {
    expect(normalizeGithubLogin("  Ari ")).toBe("ari");
    expect(normalizeGithubLogin("")).toBeNull();
    expect(normalizeGithubLogin("   ")).toBeNull();
    expect(normalizeGithubLogin(null)).toBeNull();
    expect(normalizeGithubLogin(undefined)).toBeNull();
  });
});

describe("scmScopeFor", () => {
  it("passes everything through when the actor is unrestricted", () => {
    const scope = scmScopeFor(MEMBERS, null, MEMBER_ID_OF);
    expect(scope.members).toEqual(MEMBERS);
    expect(scope.logins).toBeNull();
  });

  it("narrows members to the actor's visible jira users", () => {
    const scope = scmScopeFor(MEMBERS, [101, 104], MEMBER_ID_OF);
    expect(scope.members.map((m) => m.name)).toEqual(["Ari", "Dewi"]);
    expect(scope.logins).toEqual(new Set(["ari", "dewi"]));
  });

  it("normalizes login case so row matching is case-insensitive", () => {
    const scope = scmScopeFor(MEMBERS, [102], MEMBER_ID_OF);
    expect(scope.logins).toEqual(new Set(["bima"]));
  });

  it("keeps an in-scope member with no linked login but contributes no login", () => {
    const scope = scmScopeFor(MEMBERS, [103], MEMBER_ID_OF);
    expect(scope.members.map((m) => m.name)).toEqual(["Citra"]);
    expect(scope.logins).toEqual(new Set());
  });

  it("fails closed when a scope resolves to nobody", () => {
    const scope = scmScopeFor(MEMBERS, [], MEMBER_ID_OF);
    expect(scope.members).toEqual([]);
    expect(scope.logins).toEqual(new Set());
  });

  it("drops visible jira users that never matched a roster member", () => {
    // 999 is visible but unmatched — it must not widen the roster.
    const scope = scmScopeFor(MEMBERS, [101, 999], MEMBER_ID_OF);
    expect(scope.members.map((m) => m.name)).toEqual(["Ari"]);
  });
});

describe("authorInScope", () => {
  const logins = new Set(["ari", "dewi"]);

  it("admits every author when unrestricted, including unmapped ones", () => {
    expect(authorInScope("anyone", null)).toBe(true);
    expect(authorInScope(null, null)).toBe(true);
  });

  it("admits in-scope authors regardless of case", () => {
    expect(authorInScope("ari", logins)).toBe(true);
    expect(authorInScope("ARI", logins)).toBe(true);
    expect(authorInScope(" Dewi ", logins)).toBe(true);
  });

  it("rejects out-of-scope and unattributable authors", () => {
    expect(authorInScope("bima", logins)).toBe(false);
    expect(authorInScope(null, logins)).toBe(false);
    expect(authorInScope("", logins)).toBe(false);
  });

  it("rejects everything when the scope is empty", () => {
    expect(authorInScope("ari", new Set())).toBe(false);
  });
});
