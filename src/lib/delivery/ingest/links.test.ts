import { describe, expect, it } from "vitest";
import { extractKeys, extractLinks } from "./links";

describe("extractKeys", () => {
  it("finds exact upper-case Jira keys", () => {
    expect(extractKeys("feature/ABC-123-add-thing")).toEqual(["ABC-123"]);
    expect(extractKeys("[PAY_X-9] Fix; relates to ABC-1 and ABC-1")).toEqual(["PAY_X-9", "ABC-1"]);
  });
  it("does not guess: lower case, spaces, single letter projects and glued tokens are not keys", () => {
    expect(extractKeys("abc-123")).toEqual([]);
    expect(extractKeys("ABC 123")).toEqual([]);
    expect(extractKeys("A-1")).toEqual([]);
    expect(extractKeys("xABC-123")).toEqual([]);
    expect(extractKeys("ABC-123x")).toEqual([]);
    expect(extractKeys("ABC-")).toEqual([]);
    expect(extractKeys(null)).toEqual([]);
  });
  it("accepts a key followed by punctuation or a further branch segment", () => {
    expect(extractKeys("ABC-123-fix")).toEqual(["ABC-123"]);
    expect(extractKeys("fix(ABC-123): thing")).toEqual(["ABC-123"]);
  });
});

describe("extractLinks", () => {
  it("keeps one row per key with the strongest evidence, sorted by key", () => {
    const l = extractLinks({ branch: "feat/BBB-2", title: "BBB-2 and AAA-1", commitSubjects: ["AAA-1 x", "CCC-3 y", null] });
    expect(l).toEqual([
      { issueKey: "AAA-1", evidence: "title" },
      { issueKey: "BBB-2", evidence: "branch_name" },
      { issueKey: "CCC-3", evidence: "commit_subject" },
    ]);
  });
  it("returns nothing when nothing matches", () => {
    expect(extractLinks({ branch: "main", title: "cleanup" })).toEqual([]);
  });
});
