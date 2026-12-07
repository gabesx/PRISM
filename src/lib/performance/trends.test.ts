import { describe, expect, it } from "vitest";
import {
  aggregateTrendEvents,
  buildTrends,
  extractTrendEvents,
  type QualityEvent,
  type ThroughputEvent,
} from "@/lib/performance/trends";
import { testCfg, testIssue } from "@/lib/performance/test-fixtures";

const cfg = testCfg();

describe("extractTrendEvents", () => {
  it("emits one throughput event per distinct done issue, attribution and points carried through", () => {
    const events = extractTrendEvents({
      cfg,
      issues: [
        testIssue({
          issueKey: "AF-1",
          statusName: "Done",
          assigneeId: 7,
          testerId: 9,
          resolutionDate: "2026-01-10",
          storyPoint: 5,
        }),
      ],
      start: "2026-01-01",
      end: "2026-01-31",
    });
    expect(events.throughput).toEqual([
      { issueKey: "AF-1", assigneeId: 7, testerId: 9, completionDate: "2026-01-10", points: 5 },
    ]);
  });

  it("excludes issues not classified done, excluded issues, and issues outside the date range", () => {
    const events = extractTrendEvents({
      cfg,
      issues: [
        testIssue({ issueKey: "AF-1", statusName: "To Do", resolutionDate: "2026-01-10" }),
        testIssue({ issueKey: "AF-2", statusName: "Done", excluded: true, resolutionDate: "2026-01-10" }),
        testIssue({ issueKey: "AF-3", statusName: "Done", resolutionDate: "2025-12-31" }),
      ],
      start: "2026-01-01",
      end: "2026-01-31",
    });
    expect(events.throughput).toEqual([]);
  });

  it("falls back to updated_date when resolution_date is missing", () => {
    const events = extractTrendEvents({
      cfg,
      issues: [testIssue({ issueKey: "AF-1", statusName: "Done", resolutionDate: null, updatedDate: "2026-01-15" })],
      start: "2026-01-01",
      end: "2026-01-31",
    });
    expect(events.throughput[0].completionDate).toBe("2026-01-15");
  });

  it("emits a quality event per defect/bug issue, deduped by issueKey+kind", () => {
    const events = extractTrendEvents({
      cfg,
      issues: [
        testIssue({
          issueKey: "AF-9",
          typeName: "Defect",
          createdDate: "2026-01-05",
          reporterName: "Ada",
          priorityName: "High",
          severityName: "Critical",
        }),
        testIssue({ issueKey: "AF-10", typeName: "Bug", createdDate: "2026-01-06" }),
        testIssue({ issueKey: "AF-11", typeName: "Story", createdDate: "2026-01-06" }),
      ],
      start: "2026-01-01",
      end: "2026-01-31",
    });
    expect(events.quality).toEqual([
      {
        issueKey: "AF-9",
        kind: "defect",
        reporterName: "Ada",
        date: "2026-01-05",
        summary: "test",
        priority: "High",
        severity: "Critical",
      },
      {
        issueKey: "AF-10",
        kind: "bug",
        reporterName: "Alice",
        date: "2026-01-06",
        summary: "test",
        priority: null,
        severity: null,
      },
    ]);
  });
});

describe("aggregateTrendEvents", () => {
  const throughput = (over: Partial<ThroughputEvent>): ThroughputEvent => ({
    issueKey: "AF-1",
    assigneeId: 1,
    testerId: null,
    completionDate: "2026-01-10",
    points: 3,
    ...over,
  });
  const quality = (over: Partial<QualityEvent>): QualityEvent => ({
    issueKey: "AF-9",
    kind: "defect",
    reporterName: "Ada",
    date: "2026-01-10",
    summary: "test",
    priority: null,
    severity: null,
    ...over,
  });

  it("buckets by month and only counts events the credits predicate accepts", () => {
    const { buckets } = aggregateTrendEvents({
      events: {
        throughput: [
          throughput({ assigneeId: 1, points: 5, completionDate: "2026-01-10" }),
          throughput({ issueKey: "AF-2", assigneeId: 2, points: 8, completionDate: "2026-01-20" }),
        ],
        quality: [],
      },
      start: "2026-01-01",
      end: "2026-01-31",
      granularity: "month",
      creditsThroughput: (e) => e.assigneeId === 1,
      creditsQuality: () => false,
    });
    const jan = buckets.find((b) => b.period === "2026-01")!;
    expect(jan.completed_point).toBe(5);
    expect(jan.completed_task).toBe(1);
  });

  it("splits quality by priority/severity and reports whether severity data exists", () => {
    const { breakdown } = aggregateTrendEvents({
      events: {
        throughput: [],
        quality: [
          quality({ issueKey: "AF-9", priority: "High", severity: "Critical" }),
          quality({ issueKey: "AF-10", priority: "High", severity: null }),
        ],
      },
      start: "2026-01-01",
      end: "2026-01-31",
      granularity: "month",
      creditsThroughput: () => false,
      creditsQuality: () => true,
    });
    expect(breakdown.by_priority).toEqual({ High: 2 });
    expect(breakdown.by_severity).toEqual({ Critical: 1 });
    expect(breakdown.severity_available).toBe(true);
  });

  it("sorts quality_items most-recent-first", () => {
    const { quality_items } = aggregateTrendEvents({
      events: {
        throughput: [],
        quality: [quality({ issueKey: "AF-1", date: "2026-01-05" }), quality({ issueKey: "AF-2", date: "2026-01-20" })],
      },
      start: "2026-01-01",
      end: "2026-01-31",
      granularity: "month",
      creditsThroughput: () => false,
      creditsQuality: () => true,
    });
    expect(quality_items.map((i) => i.key)).toEqual(["AF-2", "AF-1"]);
  });
});

describe("buildTrends (NormIssue-based wrapper)", () => {
  it("matches aggregateTrendEvents over the same issues, scoped to one assignee", () => {
    const issues = [
      testIssue({ issueKey: "AF-1", statusName: "Done", assigneeId: 1, resolutionDate: "2026-01-10", storyPoint: 5 }),
      testIssue({ issueKey: "AF-2", statusName: "Done", assigneeId: 2, resolutionDate: "2026-01-12", storyPoint: 8 }),
    ];
    const result = buildTrends({
      cfg,
      issues,
      start: "2026-01-01",
      end: "2026-01-31",
      granularity: "month",
      creditsThroughput: (i) => i.assigneeId === 1,
      creditsQuality: () => false,
    });
    const jan = result.buckets.find((b) => b.period === "2026-01")!;
    expect(jan.completed_point).toBe(5);
    expect(jan.completed_task).toBe(1);
  });
});
