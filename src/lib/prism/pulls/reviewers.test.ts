import { describe, expect, it } from "vitest";
import { latestReviews } from "./reviewers";

const r = (authorLogin: string | null, state: string, day: number) => ({ authorLogin, state, submittedAt: new Date(Date.UTC(2026, 10, day)) });

describe("latestReviews", () => {
  it("lists someone who only commented", () => {
    expect(latestReviews([r("eve", "COMMENTED", 1)], "alice")).toEqual([{ login: "eve", state: "commented" }]);
  });
  it("keeps the newest decision, whatever the order; a later comment does not replace it", () => {
    expect(latestReviews([r("Eve", "APPROVED", 3), r("eve", "CHANGES_REQUESTED", 1), r("eve", "COMMENTED", 5)], "alice")).toEqual([{ login: "Eve", state: "approved" }]);
    expect(latestReviews([r("eve", "COMMENTED", 5), r("eve", "DISMISSED", 1)], null)).toEqual([{ login: "eve", state: "dismissed" }]);
  });
  it("leaves out the author's own replies, pending drafts and deleted accounts", () => {
    expect(latestReviews([r("Alice", "COMMENTED", 1), r("bob", "PENDING", 1), r(null, "APPROVED", 1)], "alice")).toEqual([]);
  });
});
