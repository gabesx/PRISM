import { describe, expect, it } from "vitest";
import { earliestNonAuthorTouch, isBotActor, resolveReview } from "@/lib/scm/firstReviewAt";

describe("earliestNonAuthorTouch", () => {
  it("returns earliest non-author timestamp", () => {
    expect(
      earliestNonAuthorTouch("alice", [
        { login: "alice", at: "2026-07-01T10:00:00Z" },
        { login: "bob", at: "2026-07-01T12:00:00Z" },
        { login: "carol", at: "2026-07-01T11:00:00Z" },
      ])
    ).toBe("2026-07-01T11:00:00Z");
  });

  it("is case-insensitive on login", () => {
    expect(
      earliestNonAuthorTouch("Alice", [{ login: "ALICE", at: "2026-07-01T10:00:00Z" }])
    ).toBeNull();
  });

  it("returns null when no valid non-author touches", () => {
    expect(earliestNonAuthorTouch("alice", [])).toBeNull();
    expect(
      earliestNonAuthorTouch("alice", [{ login: "bob", at: "not-a-date" }])
    ).toBeNull();
  });
});

describe("resolveReview", () => {
  it("returns first review timing plus distinct reviewers in chronological order", () => {
    const r = resolveReview("alice", [
      { login: "alice", at: "2026-07-01T09:00:00Z" }, // author — excluded
      { login: "carol", at: "2026-07-01T12:00:00Z" },
      { login: "bob", at: "2026-07-01T11:00:00Z" },
      { login: "bob", at: "2026-07-01T13:00:00Z" }, // duplicate reviewer
    ]);
    expect(r.at).toBe("2026-07-01T11:00:00Z");
    expect(r.firstReviewer).toBe("bob");
    expect(r.reviewers).toEqual(["bob", "carol"]);
  });

  it("returns empty reviewer info when only the author touched the PR", () => {
    const r = resolveReview("alice", [{ login: "ALICE", at: "2026-07-01T10:00:00Z" }]);
    expect(r.at).toBeNull();
    expect(r.firstReviewer).toBeNull();
    expect(r.reviewers).toEqual([]);
  });
});

describe("isBotActor", () => {
  it("flags GitHub user type Bot regardless of case", () => {
    expect(isBotActor({ login: "renovate", type: "Bot" })).toBe(true);
    expect(isBotActor({ login: "renovate", type: "bot" })).toBe(true);
  });

  it("flags logins ending with [bot] case-insensitively", () => {
    expect(isBotActor({ login: "dependabot[bot]" })).toBe(true);
    expect(isBotActor({ login: "Coderabbitai[BOT]", type: "User" })).toBe(true);
  });

  it("keeps humans and unknown actors", () => {
    expect(isBotActor({ login: "alice", type: "User" })).toBe(false);
    expect(isBotActor({ login: "robotics-fan" })).toBe(false);
    expect(isBotActor({ login: null, type: null })).toBe(false);
  });
});
