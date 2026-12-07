import { describe, expect, it } from "vitest";
import { packIssueSet, unpackIssueSet } from "./issueCacheCodec";
import { testIssue } from "./test-fixtures";
import { cacheValueByteSize, planRedisStore, REDIS_VALUE_SIZE_CAP_BYTES } from "./cache";
import { compactScmMetadata } from "./scmMeta";
import { toDashboardRow, type ScmWindowRow } from "./scmWindow";

describe("issueCacheCodec", () => {
  it("round-trips every consumer field except unused fromHistory", () => {
    const issue = testIssue({
      summary: "Checkout",
      labels: ["ac-related"],
      fromHistory: true,
    });
    const packed = packIssueSet({
      issues: [issue],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-10",
    });
    const unpacked = unpackIssueSet(packed);
    expect(unpacked.mode).toBe("jira_table_history");
    expect(unpacked.latestCreatedDate).toBe("2026-07-10");
    expect(unpacked.issues[0]).toMatchObject({ ...issue, fromHistory: false });
  });

  it("packs a semester-sized issue set small enough to gzip under the Redis cap", () => {
    const issues = Array.from({ length: 4000 }, (_, i) =>
      testIssue({
        id: i + 1,
        issueKey: `AF-${i + 1}`,
        summary: `Issue ${i} checkout payment inventory`,
        assigneeName: i % 2 ? "Alice" : "Bob",
        reporterName: "Cara",
      })
    );
    const packed = packIssueSet({ issues, mode: "jira_table_history", latestCreatedDate: "2026-08-01" });
    const raw = cacheValueByteSize(issues)!;
    const packedBytes = cacheValueByteSize(packed)!;
    expect(packedBytes).toBeLessThan(raw);
    const plan = planRedisStore(packed);
    expect(plan.action).toBe("set");
    expect(plan.storedBytes ?? Infinity).toBeLessThanOrEqual(REDIS_VALUE_SIZE_CAP_BYTES);
  });

  it("defaults missing packed columns instead of shifting fields", () => {
    const packed = packIssueSet({
      issues: [testIssue({ dueDate: "2026-08-31", excluded: true })],
      mode: "database",
      latestCreatedDate: null,
    });
    const legacyRow = (packed.issues[0] as unknown[]).slice(0, -2);
    const unpacked = unpackIssueSet({ ...packed, issues: [legacyRow] });
    expect(unpacked.issues[0].dueDate).toBeNull();
    expect(unpacked.issues[0].excluded).toBe(false);
  });
});

describe("compact SCM window rows", () => {
  it("drops unused metadata keys and unused author/provider fields", () => {
    const meta = compactScmMetadata(
      JSON.stringify({
        number: 12,
        created_at: "2026-07-01T00:00:00.000Z",
        merged_at: "2026-07-02T00:00:00.000Z",
        first_review_at: "2026-07-01T12:00:00.000Z",
        reviewers: ["bob"],
        additions: 10,
        deletions: 2,
        extra_blob: "x".repeat(5000),
        changed_files: 99,
      })
    );
    expect(meta).toEqual({
      number: 12,
      created_at: "2026-07-01T00:00:00.000Z",
      merged_at: "2026-07-02T00:00:00.000Z",
      first_review_at: "2026-07-01T12:00:00.000Z",
      reviewers: ["bob"],
      additions: 10,
      deletions: 2,
    });
    expect(JSON.stringify(meta)).not.toContain("extra_blob");
  });

  it("fits a cap-sized compact window (with gzip) under the Redis SET cap", () => {
    const row = (i: number): ScmWindowRow => ({
      kind: "pr",
      state: "merged",
      title: `Fix checkout ${i}`,
      url: `https://github.com/org/web/pull/${i}`,
      authorName: "alice",
      authorHandle: "alice",
      occurredAt: "2026-07-10T18:00:00.000Z",
      metadata: compactScmMetadata({
        number: i,
        created_at: "2026-07-10T00:00:00.000Z",
        merged_at: "2026-07-10T18:00:00.000Z",
        first_review_at: "2026-07-10T06:00:00.000Z",
        reviewers: ["bob"],
        additions: 12,
        deletions: 3,
      }),
      repositoryId: 1,
      repositoryFullName: "org/web",
    });
    const rows = Array.from({ length: 12000 }, (_, i) => row(i));
    const window = {
      rows,
      openPrs: rows.slice(0, 200),
      commits: Array.from({ length: 2000 }, (_, i) => ({
        login: i % 2 ? "alice" : "bob",
        repositoryId: 1,
        day: "2026-07-10",
        count: 3,
        lastAt: "2026-07-10T18:00:00.000Z",
      })),
      allRoster: [
        { id: 1, name: "Alice", division: "Backend", githubLogin: "alice" },
        { id: 2, name: "Bob", division: "Backend", githubLogin: "bob" },
      ],
      truncation: { truncated: true, cap: 12000, oldest_retained: rows[11999].occurredAt },
      openPrTruncation: { truncated: false, cap: 5000, oldest_retained: null },
      syncedAt: "2026-07-27T00:00:00.000Z",
    };
    const plan = planRedisStore(window);
    expect(plan.action).toBe("set");
    expect(plan.storedBytes ?? Infinity).toBeLessThanOrEqual(REDIS_VALUE_SIZE_CAP_BYTES);
    const revived = toDashboardRow(rows[0]);
    expect(revived.provider).toBe("github");
    expect(revived.authorEmail).toBeNull();
  });
});
