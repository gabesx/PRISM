import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { previousPeriod } from "./scmDashboard";
import { inclusiveUtcRange } from "./dateRange";
import type { ScmWindowRow } from "./scmWindow";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({ getCacheVersion: async () => 1 }));

const { loadScmWindow, commitAggregatesFromWindow, windowRowInRange } = await import("./scmWindow");

const pr = (handle: string, occurredAt: string, title: string) => ({
  kind: "pr",
  state: "merged",
  title,
  url: `https://gh/${title}`,
  authorName: handle,
  authorHandle: handle,
  occurredAt: new Date(occurredAt),
  metadata: JSON.stringify({
    number: 1,
    created_at: occurredAt,
    merged_at: occurredAt,
    extra: "drop-me",
  }),
  repositoryId: 1,
  repository: { fullName: "org/web" },
});

beforeEach(() => {
  db.reset();
  db.on("scmActivity.findMany", (args: { where?: { state?: string } }) =>
    args?.where?.state === "open"
      ? []
      : [
          pr("alice", "2026-07-10T18:00:00.000Z", "current"),
          pr("alice", "2026-06-20T18:00:00.000Z", "previous"),
        ]
  );
  db.on("squadRosterMember.findMany", [
    { id: 1, name: "Alice", division: "Backend", githubLogin: "alice" },
  ]);
  db.on("scmActivity.aggregate", { _max: { occurredAt: new Date("2026-07-27T00:00:00Z") } });
  db.on("scmSyncRun.findFirst", { finishedAt: new Date("2026-07-27T00:00:00Z") });
  db.on("$queryRaw", [
    {
      login: "alice",
      repositoryId: 1,
      day: new Date("2026-07-10T00:00:00Z"),
      count: 4,
      lastAt: new Date("2026-07-10T18:00:00Z"),
    },
    {
      login: "alice",
      repositoryId: 1,
      day: new Date("2026-06-20T00:00:00Z"),
      count: 2,
      lastAt: new Date("2026-06-20T18:00:00Z"),
    },
  ]);
});

describe("loadScmWindow", () => {
  it("shares one Postgres activity read across two callers of the same Y-m-d range", async () => {
    const a = await loadScmWindow({ startYmd: "2026-07-01", endYmd: "2026-07-27", ttlMinutes: 15 });
    const b = await loadScmWindow({ startYmd: "2026-07-01", endYmd: "2026-07-27", ttlMinutes: 15 });
    expect(db.callKeys().filter((k) => k === "scmActivity.findMany")).toHaveLength(2); // rows + open PRs, once
    expect(db.callKeys().filter((k) => k === "$queryRaw")).toHaveLength(1);
    expect(a.refreshed).toBe(true);
    expect(b.refreshed).toBe(false);
    expect(b.value.rows).toEqual(a.value.rows);
  });

  it("stores compact metadata without extra GitHub blob keys", async () => {
    const { value } = await loadScmWindow({
      startYmd: "2026-08-01",
      endYmd: "2026-08-20",
      ttlMinutes: 15,
    });
    expect(value.rows[0].metadata).toMatchObject({ created_at: expect.any(String) });
    expect(JSON.stringify(value.rows[0].metadata)).not.toContain("drop-me");
  });
});

describe("events filtering of the shared window", () => {
  it("drops previous-period rows before events aggregation", () => {
    const { start, end } = inclusiveUtcRange("2026-07-01", "2026-07-27");
    const prev = previousPeriod(start, end);
    const current: ScmWindowRow = {
      kind: "pr",
      state: "merged",
      title: "current",
      url: null,
      authorName: "alice",
      authorHandle: "alice",
      occurredAt: "2026-07-10T18:00:00.000Z",
      metadata: null,
      repositoryId: 1,
      repositoryFullName: "org/web",
    };
    const previous: ScmWindowRow = {
      ...current,
      title: "previous",
      occurredAt: prev.start.toISOString(),
    };
    expect(windowRowInRange(current, start, end)).toBe(true);
    expect(windowRowInRange(previous, start, end)).toBe(false);
  });

  it("collapses commit days in the requested range only", () => {
    const aggs = commitAggregatesFromWindow(
      [
        { login: "alice", repositoryId: 1, day: "2026-07-10", count: 4, lastAt: "2026-07-10T18:00:00.000Z" },
        { login: "alice", repositoryId: 1, day: "2026-06-20", count: 2, lastAt: "2026-06-20T18:00:00.000Z" },
      ],
      "2026-07-01",
      "2026-07-27",
      null
    );
    expect(aggs).toEqual([
      { login: "alice", repositoryId: 1, count: 4, lastAt: new Date("2026-07-10T18:00:00.000Z") },
    ]);
  });
});
