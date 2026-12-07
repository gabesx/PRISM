import { describe, expect, it } from "vitest";
import { attachGithubPrCounts, countMergedPrsByLogin } from "@/lib/performance/githubPrCounts";
import { testRow } from "@/lib/performance/test-fixtures";
import type { ScmWindowRow } from "@/lib/performance/scmWindow";

const start = new Date("2026-08-01T00:00:00.000Z");
const end = new Date("2026-08-31T23:59:59.999Z");

function row(over: Partial<ScmWindowRow>): ScmWindowRow {
  return {
    kind: "pr",
    state: "merged",
    title: "x",
    url: null,
    authorName: null,
    authorHandle: "ada",
    occurredAt: "2026-08-10T12:00:00.000Z",
    metadata: null,
    repositoryId: 1,
    repositoryFullName: "org/repo",
    ...over,
  };
}

describe("countMergedPrsByLogin", () => {
  it("counts merged PRs in range, keyed by lowercased login", () => {
    const map = countMergedPrsByLogin(
      [
        row({ authorHandle: "Ada" }),
        row({ authorHandle: "ada", occurredAt: "2026-08-11T00:00:00.000Z" }),
        row({ authorHandle: "budi" }),
        row({ kind: "pr", state: "open" }),
        row({ kind: "issue", state: "merged" }),
        row({ occurredAt: "2026-07-01T00:00:00.000Z" }),
      ],
      start,
      end
    );
    expect(map.get("ada")).toBe(2);
    expect(map.get("budi")).toBe(1);
  });
});

describe("attachGithubPrCounts", () => {
  it("joins roster logins onto team rows; unmapped people stay 0", () => {
    const rows = [
      testRow({ user_id: 1, name: "Ada" }),
      testRow({ user_id: 2, name: "Budi" }),
    ];
    const counts = new Map([["ada", 4]]);
    const logins = new Map([[1, "Ada"]]);
    const out = attachGithubPrCounts(rows, counts, logins);
    expect(out[0].github_pr_total).toBe(4);
    expect(out[1].github_pr_total).toBe(0);
  });
});
