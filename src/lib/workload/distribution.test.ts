import { describe, expect, it } from "vitest";
import { buildDistribution, sideBySide, weeklyTrend, type WorkloadIssue } from "./distribution";

const AS_OF = "2026-03-30"; // a Monday
let n = 0;
const iss = (o: Partial<WorkloadIssue> = {}): WorkloadIssue => ({
  key: `X-${++n}`, assigneeId: 1, squad: "Alpha", project: "X", priority: "High", type: "Story", status: "In Progress", workflow: "in_progress",
  excluded: false, wipExcluded: false, points: 3, created: "2026-03-20", resolved: null, sprint: "S1", blocked: false, ...o,
});
const build = (issues: WorkloadIssue[], extra: { wipLimit?: number } = {}) => buildDistribution(issues, { asOf: AS_OF, ...extra });

describe("counting", () => {
  it("counts each issue once even if it appears twice in the input, and never counts cancelled work", () => {
    const a = iss({ key: "X-1" });
    const r = build([a, { ...a }, iss({ excluded: true, workflow: "backlog" }), iss({ workflow: "done", resolved: "2026-03-25" })]);
    expect(r.active.issues).toBe(1);
    expect(r.scope).toEqual({ issues: 2, cancelledExcluded: 1 });
  });

  it("puts each issue in exactly one squad bucket, so squad totals equal the whole", () => {
    const r = build([iss({ squad: "Alpha" }), iss({ squad: "Beta" }), iss({ squad: null }), iss({ squad: "Alpha", assigneeId: null })]);
    expect(r.bySquad.reduce((s, x) => s + x.issues, 0)).toBe(r.active.issues);
    expect(r.bySquad.map((s) => s.name).sort()).toEqual(["Alpha", "Beta", "No squad"]);
    expect(r.bySquad.find((s) => s.name === "Alpha")).toMatchObject({ issues: 2, unassignedIssues: 1 });
  });

  it("treats a wip-excluded type as active work but not WIP", () => {
    const r = build([iss({ type: "Epic", wipExcluded: true }), iss()]);
    expect(r.active).toMatchObject({ issues: 2 });
    expect(r.active.wip.issues).toBe(1);
  });

  it("keeps story points and issue counts separate and reports missing estimates instead of counting them as zero effort", () => {
    const r = build([iss({ points: 5 }), iss({ points: null }), iss({ points: 2 })]);
    expect(r.active.points).toEqual({ sum: 7, estimated: 2, missing: 1 });
    expect(r.byPriority[0]).toMatchObject({ issues: 3, points: 7, missingPoints: 1 });
    expect(r.warnings.map((w) => w.code)).toContain("missing_story_points");
  });

  it("handles an empty backlog without dividing by zero or alarming", () => {
    const r = build([]);
    expect(r.active.issues).toBe(0);
    expect(r.concentration).toEqual([]);
    expect(r.backlog.rising).toBeNull();
    expect(r.aging.oldestDays).toBeNull();
    expect(r.warnings).toEqual([]);
  });
});

describe("blocked is unknown, not zero", () => {
  it("reports null when no issue carries a blocked signal", () => {
    const r = build([iss({ blocked: null }), iss({ blocked: null })]);
    expect(r.active.blocked).toEqual({ issues: null, unknown: 2 });
    expect(r.warnings.map((w) => w.code)).toContain("no_blocked_signal");
    expect(r.bySquad[0].blockedIssues).toBeNull();
  });
  it("counts blocked issues where the signal exists", () => {
    const r = build([iss({ blocked: true }), iss({ blocked: false }), iss({ blocked: null })]);
    expect(r.active.blocked).toEqual({ issues: 1, unknown: 1 });
    expect(r.warnings.map((w) => w.code)).toContain("blocked_partly_unknown");
  });
});

describe("aging", () => {
  it("buckets by age since creation, with unknown ages counted separately", () => {
    const r = build([iss({ created: "2026-03-28" }), iss({ created: "2026-03-20" }), iss({ created: "2026-03-10" }), iss({ created: "2026-02-01" }), iss({ created: "2025-11-01" }), iss({ created: null })]);
    expect(r.aging.buckets.map((b) => b.issues)).toEqual([1, 1, 1, 1, 1]);
    expect(r.aging.unknownAge).toBe(1);
    expect(r.aging.oldestDays).toBe(149);
  });
});

describe("concentration", () => {
  it("reports no share under the minimum sample", () => {
    const r = build([iss(), iss(), iss(), iss()]);
    expect(r.concentration[0]).toMatchObject({ topSharePct: null, wipIssues: 4 });
    expect(r.concentration[0].note).toMatch(/too few/);
  });
  it("reports the largest single share and flags people above the WIP limit", () => {
    const r = build([iss({ assigneeId: 1 }), iss({ assigneeId: 1 }), iss({ assigneeId: 1 }), iss({ assigneeId: 1 }), iss({ assigneeId: 2 })]);
    expect(r.concentration[0]).toMatchObject({ topSharePct: 80, assignees: 2, personsOverLimit: 1 });
    expect(r.people.find((p) => p.assigneeId === 1)?.overWipLimit).toBe(true);
    expect(r.people.find((p) => p.assigneeId === 2)?.overWipLimit).toBe(false);
  });
  it("orders people neutrally (by id), never by load", () => {
    const r = build([iss({ assigneeId: 9 }), iss({ assigneeId: 9 }), iss({ assigneeId: 2 })]);
    expect(r.people.map((p) => p.assigneeId)).toEqual([2, 9]);
  });
});

describe("weekly trend and backlog accumulation", () => {
  const history = (): WorkloadIssue[] => {
    // open at each Monday: 2,3,4,5,6 over the last 5 weeks (one new unresolved issue per week)
    const out: WorkloadIssue[] = [iss({ created: "2026-02-01" }), iss({ created: "2026-02-01" })];
    for (const d of ["2026-03-03", "2026-03-10", "2026-03-17", "2026-03-24"]) out.push(iss({ created: d, workflow: "backlog", status: "To Do" }));
    return out;
  };
  it("computes created, resolved and open-at-end per week from dates alone", () => {
    const t = weeklyTrend([iss({ created: "2026-03-24", resolved: "2026-03-26", workflow: "done" })], AS_OF, 2);
    expect(t.points).toEqual([{ weekEnd: "2026-03-23", created: 0, resolved: 0, openAtEnd: 0 }, { weekEnd: "2026-03-30", created: 1, resolved: 1, openAtEnd: 0 }]);
  });
  it("flags persistent accumulation only when open work rises every week by at least the minimum", () => {
    const r = build(history());
    expect(r.backlog.rising).toBe(true);
    expect(r.backlog.growth).toBe(4);
  });
  it("does not flag a flat or partly falling backlog", () => {
    const issues = history();
    issues[2] = { ...issues[2], workflow: "done", resolved: "2026-03-12" };
    expect(build(issues).backlog.rising).toBe(false);
  });
  it("says there is not enough history when the series is empty, instead of guessing", () => {
    expect(build([]).backlog.rising).toBeNull();
    expect(build([iss({ created: "2026-03-29" })]).backlog.rising).toBe(false); // there is data, and it does not show weekly growth
  });
  it("leaves a done issue with no resolution date off the timeline and says so", () => {
    const r = build([iss({ workflow: "done", resolved: null, created: "2026-03-01" })]);
    expect(r.trend.doneWithoutResolution).toBe(1);
    expect(r.trend.points.every((p) => p.openAtEnd === 0)).toBe(true);
    expect(r.warnings.map((w) => w.code)).toContain("done_without_resolution");
  });
});

describe("capacity next to workload", () => {
  const person = build([iss(), iss({ points: 5 })]).people[0];
  it("never derives a ratio between story points and hours", () => {
    const s = sideBySide(person, { deliveryHours: 80, status: "known", allocationPct: null });
    expect(s.allocationPct).toBeNull();
    expect(s.indicator).toBe("unknown");
    expect(s.assigned.activePoints).toBe(8);
  });
  it("flags over- and under-allocation only from recorded planned hours", () => {
    expect(sideBySide(person, { deliveryHours: 80, status: "known", allocationPct: 120 }).indicator).toBe("over_allocated");
    expect(sideBySide(person, { deliveryHours: 80, status: "known", allocationPct: 30 }).indicator).toBe("under_allocated");
    expect(sideBySide(person, { deliveryHours: 80, status: "known", allocationPct: 80 }).indicator).toBe("within");
    expect(sideBySide(person, { deliveryHours: 0, status: "unknown", allocationPct: 120 }).indicator).toBe("unknown");
    expect(sideBySide(person, null).capacity).toBeNull();
  });
});
