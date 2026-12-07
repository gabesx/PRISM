import { describe, expect, it } from "vitest";
import {
  buildScmDashboardPayload,
  previousPeriod,
  rowMatchesRosterFilter,
} from "@/lib/performance/scmDashboard";
import type { RosterFilterMember, ScmDashboardRow } from "@/lib/performance/scmDashboard";

const roster: RosterFilterMember[] = [
  { id: 1, name: "Emile", division: "QA", githubLogin: "emile" },
  { id: 2, name: "Dev", division: "dev", githubLogin: "devuser" },
];

function row(partial: Partial<ScmDashboardRow> & Pick<ScmDashboardRow, "kind" | "occurredAt">): ScmDashboardRow {
  return {
    state: null,
    title: "Item",
    url: null,
    provider: "github",
    authorEmail: null,
    authorName: null,
    authorHandle: null,
    metadata: null,
    repository: null,
    ...partial,
  };
}

describe("rowMatchesRosterFilter", () => {
  const loginMap = new Map(roster.map((m) => [m.githubLogin!.toLowerCase(), m]));

  it("passes all rows when no filter", () => {
    const r = row({ kind: "commit", occurredAt: new Date(), authorHandle: "random" });
    expect(rowMatchesRosterFilter(r, loginMap, null, null)).toBe(true);
  });

  it("filters by division via github login", () => {
    const r = row({ kind: "commit", occurredAt: new Date(), authorHandle: "emile" });
    expect(rowMatchesRosterFilter(r, loginMap, "QA", null)).toBe(true);
    expect(rowMatchesRosterFilter(r, loginMap, "dev", null)).toBe(false);
  });
});

describe("buildScmDashboardPayload", () => {
  it("computes PR cycle stage medians and hides tiny prior %", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-27T23:59:59.999Z");
    const prev = previousPeriod(start, end);

    const rows: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "merged",
        authorHandle: "emile",
        occurredAt: new Date("2026-07-10T18:00:00.000Z"),
        metadata: JSON.stringify({
          created_at: "2026-07-10T00:00:00.000Z",
          merged_at: "2026-07-10T18:00:00.000Z",
          first_review_at: "2026-07-10T06:00:00.000Z",
        }),
      }),
      row({
        kind: "pr",
        state: "merged",
        authorHandle: "emile",
        occurredAt: prev.start,
        metadata: JSON.stringify({
          created_at: prev.start.toISOString(),
          merged_at: new Date(prev.start.getTime() + 8 * 60_000).toISOString(),
          first_review_at: new Date(prev.start.getTime() + 4 * 60_000).toISOString(),
        }),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    expect(payload.pr_cycle_time.sample_current).toBe(1);
    expect(payload.pr_cycle_time.open_to_first_review_hours).toBe(6);
    expect(payload.pr_cycle_time.first_review_to_merge_hours).toBe(12);
    expect(payload.pr_cycle_time.open_to_first_review_previous).toBe(0.1);
    expect(payload.pr_cycle_time.first_review_to_merge_previous).toBe(0.1);
    // Raw prior stage medians are ~0.067h, so change_pct must remain null after display rounding.
    expect(payload.pr_cycle_time.open_to_first_review_change_pct).toBeNull();
    expect(payload.pr_cycle_time.first_review_to_merge_change_pct).toBeNull();
  });

  it("computes cards and period-over-period deltas", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-27T23:59:59.999Z");
    const prevStart = previousPeriod(start, end).start;

    const rows: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "merged",
        authorHandle: "emile",
        occurredAt: new Date("2026-07-10T12:00:00.000Z"),
        metadata: JSON.stringify({ created_at: "2026-07-08T12:00:00.000Z" }),
      }),
      row({
        kind: "commit",
        authorHandle: "emile",
        occurredAt: new Date("2026-07-11T12:00:00.000Z"),
      }),
      row({
        kind: "pr",
        state: "merged",
        authorHandle: "emile",
        occurredAt: prevStart,
        metadata: JSON.stringify({ created_at: prevStart.toISOString() }),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: "QA",
      personId: null,
      syncedAt: new Date("2026-07-20T00:00:00.000Z"),
      commitDaily: new Map([["2026-07-11", 1]]), // commits now come from SQL, not rows
      openPrs: [],
    });

    expect(payload.cards.find((c) => c.key === "prs_merged")?.value).toBe(1);
    expect(payload.cards.find((c) => c.key === "commits")?.value).toBe(1);
    expect(payload.filters.divisions).toEqual(expect.arrayContaining(["QA", "dev"]));
    expect(payload.filters.divisions).toHaveLength(2);
    expect(payload.tasks_done).toHaveLength(1);
  });

  it("takes the commits metric from the SQL day-buckets, not commit rows", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");

    // A commit row is present but must be ignored — the count comes only from
    // commitDaily (which the route aggregates in SQL). Two in-window days.
    const rows: ScmDashboardRow[] = [
      row({ kind: "commit", authorHandle: "emile", occurredAt: new Date("2026-07-10T00:00:00.000Z") }),
    ];
    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map([
        ["2026-07-10", 5],
        ["2026-07-11", 3],
      ]),
      openPrs: [],
    });

    const commits = payload.cards.find((c) => c.key === "commits");
    expect(commits?.value).toBe(8); // 5 + 3 from SQL, commit row ignored
    // Sparkline reflects the SQL buckets on the right days.
    const dayIndex = (iso: string) =>
      Math.round((Date.parse(`${iso}T00:00:00.000Z`) - start.getTime()) / 86_400_000);
    expect(commits?.sparkline[dayIndex("2026-07-10")]).toBe(5);
    expect(commits?.sparkline[dayIndex("2026-07-11")]).toBe(3);
  });

  it("aggregates repo distribution and contributors over the full dataset (not the capped task lists)", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");
    const within = new Date("2026-07-15T00:00:00.000Z");

    // 25 merged PRs by "alice" across two repos, plus one open PR by "bob".
    // The recent-task lists cap at 20; the aggregates must see all 26.
    const rows: ScmDashboardRow[] = [];
    for (let i = 0; i < 25; i += 1) {
      rows.push(
        row({
          kind: "pr",
          state: "merged",
          authorName: "alice",
          authorHandle: "alice",
          occurredAt: within,
          repository: { fullName: i < 15 ? "org/repo-a" : "org/repo-b" },
          metadata: JSON.stringify({ created_at: within.toISOString() }),
        })
      );
    }
    rows.push(
      row({
        kind: "pr",
        state: "open",
        authorName: "bob",
        authorHandle: "bob",
        occurredAt: within,
        repository: { fullName: "org/repo-c" },
        metadata: JSON.stringify({ created_at: within.toISOString() }),
      })
    );

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    // Task lists are capped, but the aggregates cover the full 26 items.
    expect(payload.tasks_done).toHaveLength(20);
    expect(payload.repo_distribution).toEqual([
      ["org/repo-a", 15],
      ["org/repo-b", 10],
      ["org/repo-c", 1],
    ]);
    const alice = payload.contributors.find((c) => c.name === "alice");
    const bob = payload.contributors.find((c) => c.name === "bob");
    expect(alice).toMatchObject({ name: "alice", done: 25, inProgress: 0, total: 25 });
    expect(bob).toMatchObject({ name: "bob", done: 0, inProgress: 1, total: 1 });
    // Drill-down: authored items are attached (capped at 100).
    expect(alice?.items).toHaveLength(25);
    expect(alice?.items.every((it) => it.status === "done")).toBe(true);
    expect(bob?.items).toEqual([
      { title: "Item", url: null, repo: "org/repo-c", status: "in progress" },
    ]);
  });

  it("derives topics from every work-item title, not just the capped task lists", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");
    const within = new Date("2026-07-15T00:00:00.000Z");

    // 25 merged PRs titled "checkout flow" — a word appearing 25× can only reach
    // that count if topics scan the full set (the task list caps at 20).
    const rows: ScmDashboardRow[] = [];
    for (let i = 0; i < 25; i += 1) {
      rows.push(
        row({
          kind: "pr",
          state: "merged",
          authorHandle: "alice",
          occurredAt: within,
          title: "Checkout UI polish for the flow",
          metadata: JSON.stringify({ created_at: within.toISOString() }),
        })
      );
    }

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    const words = payload.topics.map((t) => t.topic);
    const checkout = payload.topics.find((t) => t.topic === "checkout");
    expect(checkout?.count).toBe(25);
    expect(checkout?.items).toHaveLength(25); // drill-down items attached
    expect(checkout?.items[0]).toMatchObject({ title: "Checkout UI polish for the flow", status: "done" });
    expect(words).toContain("polish");
    expect(words).not.toContain("ui"); // < 4 chars, excluded
    expect(words).not.toContain("the"); // stop word, excluded
  });

  it("only lists in-progress items that were active in the selected range", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");

    const rows: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "open",
        title: "Active in July",
        authorHandle: "emile",
        occurredAt: new Date("2026-07-15T00:00:00.000Z"),
      }),
      row({
        kind: "pr",
        state: "open",
        title: "Last touched in June",
        authorHandle: "emile",
        occurredAt: new Date("2026-06-20T00:00:00.000Z"),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    expect(payload.tasks_in_progress.map((t) => t.title)).toEqual(["Active in July"]);
  });

  it("attaches the reviewed PRs to each review-load entry for drill-down", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");
    const within = new Date("2026-07-10T00:00:00.000Z");

    const rows: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "merged",
        title: "Fix login",
        url: "https://gh/pr/1",
        authorHandle: "emile",
        occurredAt: within,
        repository: { fullName: "org/web" },
        metadata: JSON.stringify({ created_at: within.toISOString(), reviewers: ["carol"] }),
      }),
      row({
        kind: "pr",
        state: "merged",
        title: "Add cache",
        url: "https://gh/pr/2",
        authorHandle: "emile",
        occurredAt: within,
        repository: { fullName: "org/api" },
        metadata: JSON.stringify({ created_at: within.toISOString(), reviewers: ["carol"] }),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    const carol = payload.review_load.find((r) => r.login === "carol");
    expect(carol?.reviews).toBe(2);
    expect(carol?.items).toEqual([
      { title: "Fix login", url: "https://gh/pr/1", repo: "org/web" },
      { title: "Add cache", url: "https://gh/pr/2", repo: "org/api" },
    ]);
  });

  it("flags open PRs older than the threshold, oldest first, and ignores fresh/closed ones", () => {
    const now = new Date("2026-07-20T00:00:00.000Z").getTime();
    const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString();

    // openPrs is a current-state list (independent of the date range).
    const openPrs: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "open",
        title: "Old, unreviewed",
        url: "https://gh/pr/10",
        authorHandle: "emile",
        authorName: "Emile",
        occurredAt: new Date(now),
        repository: { fullName: "org/web" },
        metadata: JSON.stringify({ created_at: daysAgo(9) }),
      }),
      row({
        kind: "pr",
        state: "open",
        title: "Somewhat old, reviewed",
        url: "https://gh/pr/11",
        authorHandle: "emile",
        occurredAt: new Date(now),
        metadata: JSON.stringify({ created_at: daysAgo(4), first_review_at: daysAgo(2) }),
      }),
      row({
        kind: "pr",
        state: "open",
        title: "Fresh — under threshold",
        authorHandle: "emile",
        occurredAt: new Date(now),
        metadata: JSON.stringify({ created_at: daysAgo(1) }),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows: [],
      start: new Date("2026-07-01T00:00:00.000Z"),
      end: new Date("2026-07-20T00:00:00.000Z"),
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs,
      now,
    });

    expect(payload.stale_pr_threshold_days).toBe(3);
    // Oldest first; the 1-day-old PR is excluded.
    expect(payload.stale_prs.map((p) => [p.title, p.ageDays, p.reviewed])).toEqual([
      ["Old, unreviewed", 9, false],
      ["Somewhat old, reviewed", 4, true],
    ]);
    expect(payload.stale_prs[0]).toMatchObject({ author: "Emile", repo: "org/web", url: "https://gh/pr/10" });
  });

  it("scopes stale PRs to the division/person filter", () => {
    const now = new Date("2026-07-20T00:00:00.000Z").getTime();
    const openPrs: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "open",
        title: "QA PR",
        authorHandle: "emile", // roster: QA
        occurredAt: new Date(now),
        metadata: JSON.stringify({ created_at: new Date(now - 8 * 86_400_000).toISOString() }),
      }),
      row({
        kind: "pr",
        state: "open",
        title: "Dev PR",
        authorHandle: "devuser", // roster: dev
        occurredAt: new Date(now),
        metadata: JSON.stringify({ created_at: new Date(now - 8 * 86_400_000).toISOString() }),
      }),
    ];

    const payload = buildScmDashboardPayload({
      rows: [],
      start: new Date("2026-07-01T00:00:00.000Z"),
      end: new Date("2026-07-20T00:00:00.000Z"),
      roster,
      division: "QA",
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs,
      now,
    });

    expect(payload.stale_prs.map((p) => p.title)).toEqual(["QA PR"]);
  });

  it("honors a configured stale-PR threshold", () => {
    const now = new Date("2026-07-20T00:00:00.000Z").getTime();
    const openPrs: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "open",
        title: "5 days old",
        authorHandle: "emile",
        occurredAt: new Date(now),
        metadata: JSON.stringify({ created_at: new Date(now - 5 * 86_400_000).toISOString() }),
      }),
    ];
    const build = (stalePrDays: number) =>
      buildScmDashboardPayload({
        rows: [],
        start: new Date("2026-07-01T00:00:00.000Z"),
        end: new Date("2026-07-20T00:00:00.000Z"),
        roster,
        division: null,
        personId: null,
        syncedAt: null,
        commitDaily: new Map(),
        openPrs,
        now,
        stalePrDays,
      });

    expect(build(3).stale_prs).toHaveLength(1); // 5 >= 3
    expect(build(7).stale_prs).toHaveLength(0); // 5 < 7
    expect(build(7).stale_pr_threshold_days).toBe(7);
  });

  it("lists the merged-without-review PRs in review_health for drill-down", () => {
    const start = new Date("2026-07-01T00:00:00.000Z");
    const end = new Date("2026-07-31T23:59:59.999Z");
    const within = new Date("2026-07-10T00:00:00.000Z");
    const rows: ScmDashboardRow[] = [
      row({
        kind: "pr",
        state: "merged",
        title: "Reviewed one",
        authorHandle: "emile",
        occurredAt: within,
        metadata: JSON.stringify({ created_at: within.toISOString(), first_review_at: within.toISOString() }),
      }),
      row({
        kind: "pr",
        state: "merged",
        title: "Skipped review",
        url: "https://gh/pr/9",
        authorHandle: "emile",
        occurredAt: within,
        repository: { fullName: "org/web" },
        metadata: JSON.stringify({ created_at: within.toISOString() }),
      }),
    ];
    const payload = buildScmDashboardPayload({
      rows,
      start,
      end,
      roster,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [],
    });

    expect(payload.review_health.merged).toBe(2);
    expect(payload.review_health.unreviewed).toBe(1);
    expect(payload.review_health.unreviewed_items).toEqual([
      { title: "Skipped review", url: "https://gh/pr/9", repo: "org/web" },
    ]);
  });
});

describe("buildScmDashboardPayload visibility scope", () => {
  const start = new Date("2026-07-01T00:00:00.000Z");
  const end = new Date("2026-07-27T23:59:59.999Z");

  const mergedPr = (handle: string, title: string) =>
    row({
      kind: "pr",
      state: "merged",
      title,
      url: `https://gh/pr/${title}`,
      authorHandle: handle,
      authorName: handle,
      occurredAt: new Date("2026-07-10T18:00:00.000Z"),
      metadata: JSON.stringify({
        created_at: "2026-07-10T00:00:00.000Z",
        merged_at: "2026-07-10T18:00:00.000Z",
        first_review_at: "2026-07-10T06:00:00.000Z",
      }),
    });

  const build = (visibleLogins: Set<string> | null, rosterArg = roster) =>
    buildScmDashboardPayload({
      rows: [mergedPr("emile", "QA PR"), mergedPr("devuser", "Dev PR")],
      start,
      end,
      roster: rosterArg,
      division: null,
      personId: null,
      syncedAt: null,
      commitDaily: new Map(),
      openPrs: [
        row({
          kind: "pr",
          state: "open",
          title: "Dev open PR",
          authorHandle: "devuser",
          occurredAt: new Date("2026-06-01T00:00:00.000Z"),
          metadata: JSON.stringify({ created_at: "2026-06-01T00:00:00.000Z" }),
        }),
      ],
      now: new Date("2026-07-27T00:00:00.000Z").getTime(),
      visibleLogins,
    });

  it("counts every author when unrestricted", () => {
    const payload = build(null);
    expect(payload.pr_cycle_time.sample_current).toBe(2);
    expect(payload.stale_prs.map((p) => p.title)).toEqual(["Dev open PR"]);
  });

  // The regression this guards: with no division/person filter the roster
  // filter passes every row, so scope was the only thing keeping org-wide
  // activity out of a scoped actor's dashboard.
  it("excludes out-of-scope authors even with no division/person filter", () => {
    const payload = build(new Set(["emile"]));
    expect(payload.pr_cycle_time.sample_current).toBe(1);
    expect(payload.tasks_done.map((t) => t.title)).toEqual(["QA PR"]);
  });

  it("scopes the stale-PR panel, which bypasses the date range", () => {
    expect(build(new Set(["emile"])).stale_prs).toEqual([]);
    expect(build(new Set(["devuser"])).stale_prs.map((p) => p.title)).toEqual(["Dev open PR"]);
  });

  it("shows nothing when the scope resolves to no linked login", () => {
    const payload = build(new Set(), []);
    expect(payload.pr_cycle_time.sample_current).toBe(0);
    expect(payload.tasks_done).toEqual([]);
    expect(payload.stale_prs).toEqual([]);
    expect(payload.filters.people).toEqual([]);
  });
});
