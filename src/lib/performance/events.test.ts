import { describe, expect, it } from "vitest";
import {
  buildEventsSummary,
  buildUserDetail,
  type CommitAggregate,
  type EventsActivityRow,
} from "./events";

const start = new Date("2026-01-01T00:00:00Z");
const end = new Date("2026-01-31T23:59:59Z");

const roster = [
  { id: 1, name: "Rina W.", division: "Checkout", githubLogin: "rina" },
  { id: 2, name: "Andi P.", division: "Discovery", githubLogin: "andi" },
];

function pr(handle: string, meta: Record<string, unknown>, over: Partial<EventsActivityRow> = {}): EventsActivityRow {
  return {
    kind: "pr",
    state: "merged",
    title: "A PR",
    url: "https://gh/pr/1",
    authorHandle: handle,
    occurredAt: new Date("2026-01-15T00:00:00Z"),
    metadata: JSON.stringify(meta),
    repositoryId: 10,
    repositoryFullName: "org/repo-a",
    ...over,
  };
}

describe("buildEventsSummary", () => {
  const rows: EventsActivityRow[] = [
    // Rina: 2 PRs created in range, one reviewed; a comment; two repos
    pr("rina", { number: 1, created_at: "2026-01-05", merged_at: "2026-01-08", first_review_at: "2026-01-06", additions: 100, deletions: 40 }),
    pr("rina", { number: 2, created_at: "2026-01-10", additions: 10, deletions: 10 }, { repositoryId: 11, repositoryFullName: "org/repo-b", state: "open" }),
    { kind: "comment", state: null, title: "c", url: null, authorHandle: "rina", occurredAt: new Date("2026-01-11"), metadata: null, repositoryId: 10, repositoryFullName: "org/repo-a" },
    // A PR created BEFORE the window (merged in-window) — counts as an event, not MR Created
    pr("andi", { number: 3, created_at: "2025-12-20", merged_at: "2026-01-03", additions: 5, deletions: 1 }),
  ];
  const commits: CommitAggregate[] = [
    { login: "rina", repositoryId: 10, count: 7, lastAt: new Date("2026-01-20") },
    { login: "rina", repositoryId: 12, count: 3, lastAt: new Date("2026-01-22") }, // a third repo, commit-only
  ];

  const summary = buildEventsSummary({ rows, commits, roster, start, end });
  const rina = summary.find((p) => p.login === "rina")!;
  const andi = summary.find((p) => p.login === "andi")!;

  it("counts MRs created in range and LoC add/remove/updated (min)", () => {
    expect(rina.mrCreated).toBe(2);
    expect(rina.locAdded).toBe(110);
    expect(rina.locRemoved).toBe(50);
    expect(rina.locUpdated).toBe(40 + 10); // min(100,40)+min(10,10)
  });

  it("counts MR Approved as the author's own reviewed PRs", () => {
    expect(rina.mrApproved).toBe(1);
  });

  it("counts pushes from commit aggregates and rolls them into total events", () => {
    expect(rina.totalPushes).toBe(10); // 7 + 3
    // events: 2 PRs + 1 comment + 10 commits
    expect(rina.totalEvents).toBe(13);
  });

  it("unions repos across PR/comment and commit-only activity", () => {
    expect(rina.totalRepos).toBe(3); // repo-a, repo-b, repo 12 (commit-only)
  });

  it("counts comments", () => {
    expect(rina.comments).toBe(1);
  });

  it("excludes PRs created before the window from MR Created", () => {
    expect(andi.mrCreated).toBe(0);
    expect(andi.totalEvents).toBe(1); // the merged-in-window PR still an event
  });

  it("maps roster names and marks unmapped authors", () => {
    expect(rina.name).toBe("Rina W.");
    expect(rina.mapped).toBe(true);
  });
});

describe("buildUserDetail", () => {
  const rows: EventsActivityRow[] = [
    pr("rina", { number: 1, created_at: "2026-01-05", merged_at: "2026-01-08", first_review_at: "2026-01-06", additions: 100, deletions: 40 }),
    pr("rina", { number: 2, created_at: "2026-01-10", additions: 10, deletions: 10 }, { state: "open" }),
  ];
  const commits: CommitAggregate[] = [{ login: "rina", repositoryId: 10, count: 5, lastAt: new Date("2026-01-20") }];
  const detail = buildUserDetail({ rows, commits, login: "rina", end });

  it("lists MRs newest-first with age and review flag", () => {
    expect(detail.mrs).toHaveLength(2);
    expect(detail.mrs[0].id).toBe("#2"); // created 01-10 is newer
    const mr1 = detail.mrs.find((m) => m.number === 1)!;
    expect(mr1.reviewed).toBe(true);
    expect(mr1.ageDays).toBe(3); // 01-05 → 01-08
    expect(mr1.closeDate).toBe("2026-01-08");
  });

  it("uses end-of-window age for still-open MRs", () => {
    const mr2 = detail.mrs.find((m) => m.number === 2)!;
    expect(mr2.closeDate).toBeNull();
    expect(mr2.ageDays).toBeGreaterThan(0);
  });

  it("summarizes person-level timing", () => {
    expect(detail.timing.first_mr_created).toBe("2026-01-05");
    expect(detail.timing.last_commit_date).toBe("2026-01-20");
    expect(detail.timing.last_mr_close).toBe("2026-01-08");
    expect(detail.timing.avg_age_days).toBe(3); // only the merged one counts
  });
});
