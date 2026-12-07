import { describe, expect, it } from "vitest";
import {
  classifyEstimation,
  classifyStatus,
  effectiveSP,
  inDateScope,
  isQaUser,
} from "@/lib/performance/issues";
import type { NormIssue } from "@/lib/performance/issues";
import { testCfg, testIssue } from "@/lib/performance/test-fixtures";

describe("effectiveSP", () => {
  it("takes the max of story and estimated points", () => {
    expect(effectiveSP({ storyPoint: 3, estimatedStoryPoint: 5 })).toBe(5);
    expect(effectiveSP({ storyPoint: 8, estimatedStoryPoint: 2 })).toBe(8);
  });

  it("treats nulls as 0", () => {
    expect(effectiveSP({ storyPoint: null, estimatedStoryPoint: null })).toBe(0);
    expect(effectiveSP({ storyPoint: 3, estimatedStoryPoint: null })).toBe(3);
  });
});

describe("classifyEstimation", () => {
  it("returns UNKNOWN when either side is missing or non-positive", () => {
    expect(classifyEstimation(null, 3)).toBe("UNKNOWN");
    expect(classifyEstimation(3, null)).toBe("UNKNOWN");
    expect(classifyEstimation(0, 3)).toBe("UNKNOWN");
    expect(classifyEstimation(3, 0)).toBe("UNKNOWN");
  });

  it("classifies under / over / on-time from actual vs estimate", () => {
    // sp > est → finished with more points than estimated = under-estimated
    expect(classifyEstimation(5, 3)).toBe("UNDER_ESTIMATE");
    expect(classifyEstimation(2, 5)).toBe("OVER_ESTIMATE");
    expect(classifyEstimation(3, 3)).toBe("ON_TIME");
  });
});

describe("classifyStatus", () => {
  const cfg = testCfg();

  it("DB mode: done via status reference id (ref-id rung)", () => {
    expect(
      classifyStatus(
        testIssue({
          statusCategory: null,
          statusReferenceId: "10049",
          statusName: "Waiting for deployment",
        }),
        cfg
      )
    ).toBe("done");
  });

  it("DB mode: done via status name pattern when no ref id", () => {
    expect(
      classifyStatus(
        testIssue({ statusCategory: null, statusReferenceId: null, statusName: "Closed" }),
        cfg
      )
    ).toBe("done");
  });

  it("DB mode: in_progress via name pattern", () => {
    expect(
      classifyStatus(
        testIssue({ statusCategory: null, statusName: "In Progress" }),
        cfg
      )
    ).toBe("in_progress");
  });

  it("DB mode: backlog when neither done nor in progress", () => {
    expect(
      classifyStatus(testIssue({ statusCategory: null, statusName: "To Do" }), cfg)
    ).toBe("backlog");
  });

  it("live/history mode: done via category key", () => {
    expect(
      classifyStatus(
        testIssue({ statusCategory: "done", statusName: "Whatever", statusReferenceId: null }),
        cfg
      )
    ).toBe("done");
  });

  // Not an accident of the rung order: Allofresh counts "Waiting for
  // deployment" as delivered even though Jira calls the category
  // indeterminate. This test is the intended policy, not a pinned bug.
  it("live/history mode: done via ref id even when category is not done", () => {
    expect(
      classifyStatus(
        testIssue({
          statusCategory: "indeterminate",
          statusReferenceId: "10049",
          statusName: "Waiting for deployment",
        }),
        cfg
      )
    ).toBe("done");
  });

  it("live/history mode: in_progress via category key", () => {
    expect(
      classifyStatus(
        testIssue({ statusCategory: "indeterminate", statusName: "Doing" }),
        cfg
      )
    ).toBe("in_progress");
  });
});

describe("isQaUser", () => {
  const cfg = testCfg();

  it("matches mapped QA division", () => {
    expect(isQaUser("QA", "Engineer", cfg)).toBe(true);
  });

  it("matches test-engineer role as division", () => {
    expect(isQaUser("Test Engineer", null, cfg)).toBe(true);
  });

  it("falls back to role when division is empty or Other", () => {
    expect(isQaUser("", "TEST_ENGINEER", cfg)).toBe(true);
    expect(isQaUser("Other", "TEST_ENGINEER", cfg)).toBe(true);
    expect(isQaUser("Other", "Engineer", cfg)).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(isQaUser("qa", null, cfg)).toBe(true);
  });
});

// PRD §6.12 — scope is creation date; updated/resolution are a fallback only
// when created_date is missing, NOT an alternative way into the period.
describe("inDateScope", () => {
  const scope = (issue: Partial<NormIssue>, start = "2026-01-01", end: string | null = "2026-01-31") =>
    inDateScope(
      testIssue({ createdDate: null, updatedDate: null, resolutionDate: null, ...issue }),
      start,
      end
    );

  describe("with a created date", () => {
    it("includes when created inside the range", () => {
      expect(scope({ createdDate: "2026-01-01" })).toBe(true);
      expect(scope({ createdDate: "2026-01-15" })).toBe(true);
      expect(scope({ createdDate: "2026-01-31" })).toBe(true);
    });

    it("excludes when created outside the range", () => {
      expect(scope({ createdDate: "2025-12-31" })).toBe(false);
      expect(scope({ createdDate: "2026-02-01" })).toBe(false);
    });

    // The regression this guards: an issue created before the period but merely
    // touched during it used to count, inflating every throughput-derived KPI.
    it("ignores activity in range when the issue was created earlier", () => {
      expect(scope({ createdDate: "2025-01-01", updatedDate: "2026-01-15" })).toBe(false);
      expect(scope({ createdDate: "2025-01-01", resolutionDate: "2026-01-20" })).toBe(false);
      expect(
        scope({ createdDate: "2025-01-01", updatedDate: "2026-01-15", resolutionDate: "2026-01-20" })
      ).toBe(false);
    });

    it("is open-ended on the right when end is null", () => {
      expect(scope({ createdDate: "2030-06-01" }, "2026-01-01", null)).toBe(true);
      expect(scope({ createdDate: "2025-12-31" }, "2026-01-01", null)).toBe(false);
    });
  });

  describe("without a created date", () => {
    it("falls back to updated or resolution date", () => {
      expect(scope({ updatedDate: "2026-01-15" })).toBe(true);
      expect(scope({ resolutionDate: "2026-01-20" })).toBe(true);
    });

    it("excludes when the fallback dates are outside the range", () => {
      expect(scope({ updatedDate: "2025-06-15", resolutionDate: "2025-06-20" })).toBe(false);
    });

    it("excludes when no date is set at all", () => {
      expect(scope({})).toBe(false);
    });
  });
});
