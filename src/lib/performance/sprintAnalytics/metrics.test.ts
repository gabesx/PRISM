import { describe, expect, it } from "vitest";
import { analyseIssue, analyseSprint, trendOf, type IssueInput, type SprintInput } from "./metrics";

const SPRINT: SprintInput = { id: 7, name: "S7", state: "closed", boardId: 1, startAt: "2026-02-01T00:00:00.000Z", endAt: "2026-02-15T00:00:00.000Z", completeAt: "2026-02-15T00:00:00.000Z" };
const CATS: Record<string, string> = { "To Do": "new", "In Progress": "indeterminate", Done: "done", Cancelled: "done" };
const cls = { categoryOf: (s: string) => CATS[s] ?? null };
const NOW = "2026-03-01T00:00:00.000Z";
const add = (at: string, h = "1") => ({ historyId: h, at, sprintId: 7, action: "added" as const });
const rem = (at: string, h = "2") => ({ historyId: h, at, sprintId: 7, action: "removed" as const });
const done = (at: string, resolution = "Done") => ({ status: [{ at, from: "In Progress", to: "Done" }], resolution: [{ at, from: null, to: resolution }] });

let n = 0;
const issue = (over: Partial<IssueInput> = {}): IssueInput => ({
  jiraIssueId: String(++n), key: `T-${n}`, summary: null, projectKey: "T", createdAt: "2026-01-10T00:00:00.000Z", assigneeId: 1, coverage: "complete",
  sprintEvents: [add("2026-01-15T00:00:00.000Z")], currentInSprint: true, status: [], resolution: [], points: [], currentStatus: "To Do", currentPoints: null, ...over,
});
const one = (i: IssueInput, sprint = SPRINT) => analyseIssue(sprint, i, cls, NOW).result;

describe("membership", () => {
  it("committed when added before start; added-after-start when added later", () => {
    expect(one(issue())).toMatchObject({ memberAtStart: true, addedAfterStart: false, memberAtEnd: true, basis: "events" });
    expect(one(issue({ sprintEvents: [add("2026-02-05T00:00:00.000Z")] }))).toMatchObject({ memberAtStart: false, addedAfterStart: true });
  });
  it("removed before completion", () => {
    expect(one(issue({ sprintEvents: [add("2026-01-15T00:00:00.000Z"), rem("2026-02-08T00:00:00.000Z")], currentInSprint: false }))).toMatchObject({ memberAtStart: true, removedBeforeComplete: true, memberAtEnd: false });
  });
  it("multiple sprint memberships: events for another sprint do not affect this one", () => {
    const other = { historyId: "9", at: "2026-01-20T00:00:00.000Z", sprintId: 99, action: "added" as const };
    expect(one(issue({ sprintEvents: [add("2026-01-15T00:00:00.000Z"), other] }))).toMatchObject({ memberAtStart: true });
  });
  it("equal timestamps: a remove then an add in the same instant ends as a member (ordered by history id upstream)", () => {
    const t = "2026-02-03T00:00:00.000Z";
    const r = one(issue({ sprintEvents: [add("2026-01-15T00:00:00.000Z"), rem(t, "10"), add(t, "11")] }));
    expect(r.memberAtEnd).toBe(true);
  });
});

describe("missing sprint history is labelled, never silently invented", () => {
  it("complete history + no event = inferred from creation, and flagged", () => {
    const a = analyseIssue(SPRINT, issue({ sprintEvents: [], createdAt: "2026-01-20T00:00:00.000Z" }), cls, NOW);
    expect(a.result).toMatchObject({ basis: "creation_inferred", memberAtStart: true });
    expect(a.inferred).toBe(true);
  });
  it("partial history + no event = unknown membership, not counted as committed", () => {
    expect(one(issue({ sprintEvents: [], coverage: "partial" }))).toMatchObject({ basis: "unknown", memberAtStart: false, addedAfterStart: false });
  });
  it("a truncated changelog (partial) makes the sprint report incomplete, not reconstructed", () => {
    const rep = analyseSprint(SPRINT, [issue(), issue({ coverage: "partial" })], cls, NOW);
    expect(rep.committed.evidence).toBe("incomplete");
    expect(rep.confidence.coveragePartialOrMissing).toBe(1);
  });
  it("no start date or no captured issues is unavailable", () => {
    expect(analyseSprint({ ...SPRINT, startAt: null }, [issue()], cls, NOW).committed.evidence).toBe("unavailable");
    expect(analyseSprint(SPRINT, [], cls, NOW).committed.evidence).toBe("unavailable");
  });
});

describe("creation-time inference is assessed, never fabricated", () => {
  it("is strong when the issue was created during the sprint, weak when it predates the sprint start", () => {
    expect(one(issue({ sprintEvents: [], createdAt: "2026-02-03T00:00:00.000Z" })).inferenceStrength).toBe("strong");
    expect(one(issue({ sprintEvents: [], createdAt: "2026-01-20T00:00:00.000Z" })).inferenceStrength).toBe("weak");
    expect(one(issue()).inferenceStrength).toBeNull(); // from a real event: not an inference
  });
  it("with no creation date there is no inference: membership is unknown, not set to the sprint start", () => {
    const r = one(issue({ sprintEvents: [], createdAt: null }));
    expect(r).toMatchObject({ basis: "unknown", memberAtStart: false, addedAfterStart: false, inferenceStrength: null });
    const removalFirst = one(issue({ sprintEvents: [rem("2026-02-08T00:00:00.000Z")], currentInSprint: false, createdAt: null }));
    expect(removalFirst.basis).toBe("unknown");
    expect(removalFirst.memberAtStart).toBe(false);
  });
  it("a first event of 'added' needs no creation date", () => {
    expect(one(issue({ createdAt: null })).basis).toBe("events");
  });
  it("the report counts weak inferences and says so in its note", () => {
    const rep = analyseSprint(SPRINT, [issue({ sprintEvents: [], createdAt: "2026-01-20T00:00:00.000Z" }), issue({ sprintEvents: [], createdAt: "2026-02-03T00:00:00.000Z" })], cls, NOW);
    expect(rep.confidence).toMatchObject({ inferredMembership: 2, weakInference: 1 });
    expect(rep.committed.evidence).toBe("inferred");
    expect(rep.committed.note).toMatch(/1 of them were created before the sprint started/);
  });
});

describe("delivery is judged at the boundary, not from today's status", () => {
  it("done before completion = delivered; done AFTER completion = carry-over", () => {
    expect(one(issue({ ...done("2026-02-10T00:00:00.000Z"), currentStatus: "Done" })).delivery).toBe("delivered");
    expect(one(issue({ ...done("2026-02-20T00:00:00.000Z"), currentStatus: "Done" })).delivery).toBe("not_done");
  });
  it("reopened after completion does not un-deliver the sprint", () => {
    const i = issue({ status: [{ at: "2026-02-10T00:00:00.000Z", from: "In Progress", to: "Done" }, { at: "2026-02-20T00:00:00.000Z", from: "Done", to: "In Progress" }], resolution: [{ at: "2026-02-10T00:00:00.000Z", from: null, to: "Done" }, { at: "2026-02-20T00:00:00.000Z", from: "Done", to: null }], currentStatus: "In Progress" });
    expect(one(i).delivery).toBe("delivered");
  });
  it("reopened BEFORE completion is not delivered", () => {
    const i = issue({ status: [{ at: "2026-02-05T00:00:00.000Z", from: "In Progress", to: "Done" }, { at: "2026-02-09T00:00:00.000Z", from: "Done", to: "In Progress" }], resolution: [{ at: "2026-02-05T00:00:00.000Z", from: null, to: "Done" }, { at: "2026-02-09T00:00:00.000Z", from: "Done", to: null }], currentStatus: "In Progress" });
    expect(one(i).delivery).toBe("not_done");
  });
  it("cancelled work is cancelled, Done with no resolution is ambiguous, an unmapped status is unknown", () => {
    expect(one(issue({ ...done("2026-02-10T00:00:00.000Z", "Won't Do"), currentStatus: "Done" })).delivery).toBe("cancelled");
    expect(one(issue({ status: [{ at: "2026-02-10T00:00:00.000Z", from: "To Do", to: "Done" }], currentStatus: "Done" })).delivery).toBe("ambiguous");
    const a = analyseIssue(SPRINT, issue({ status: [{ at: "2026-02-10T00:00:00.000Z", from: "To Do", to: "Weird Status" }], currentStatus: "Weird Status" }), cls, NOW);
    expect(a.result.delivery).toBe("unknown");
    expect(a.unmappedStatus).toBe("Weird Status");
  });
  it("with an incomplete history and no status events, delivery is unavailable rather than guessed from today's status", () => {
    expect(one(issue({ coverage: "partial", currentStatus: "Done" })).delivery).toBe("unavailable");
  });
});

describe("story points", () => {
  it("uses the value at the boundary, from the story_points events, and never the estimate field", () => {
    const i = issue({ points: [{ at: "2026-02-03T00:00:00.000Z", from: "3", to: "8" }, { at: "2026-02-20T00:00:00.000Z", from: "8", to: "13" }], currentPoints: 13 });
    expect(one(i).points).toBe(8);
  });
  it("no change events + complete history = the current value; none known = null (unestimated)", () => {
    expect(one(issue({ currentPoints: 5 })).points).toBe(5);
    expect(one(issue({ currentPoints: null })).points).toBeNull();
  });
});

describe("sprint report", () => {
  const build = () => [
    issue({ currentPoints: 5, ...done("2026-02-10T00:00:00.000Z"), currentStatus: "Done" }), // committed, delivered
    issue({ currentPoints: 3, currentStatus: "In Progress" }), // committed, carry-over
    issue({ currentPoints: 2, ...done("2026-02-09T00:00:00.000Z", "Won't Do"), currentStatus: "Done" }), // committed, cancelled
    issue({ sprintEvents: [add("2026-02-05T00:00:00.000Z")], currentPoints: 8, ...done("2026-02-12T00:00:00.000Z"), currentStatus: "Done" }), // added, delivered
    issue({ sprintEvents: [add("2026-01-15T00:00:00.000Z"), rem("2026-02-08T00:00:00.000Z")], currentInSprint: false, currentPoints: 1 }), // removed
  ];
  const rep = analyseSprint(SPRINT, build(), cls, NOW);
  it("computes the documented formulas", () => {
    expect(rep.committed).toMatchObject({ count: 4, points: 11 });
    expect(rep.completedCommitted).toMatchObject({ count: 1, points: 5 });
    expect(rep.completionRate.rateCount).toBeCloseTo(1 / 3); // 1 delivered / (4 committed - 1 cancelled)
    expect(rep.completionRate.ratePoints).toBeCloseTo(5 / 9);
    expect(rep.addedAfterStart).toMatchObject({ count: 1, points: 8 });
    expect(rep.scopeCreep.count).toBeCloseTo(0.25);
    expect(rep.removed.count).toBe(1);
    expect(rep.carryOver.count).toBe(1);
    expect(rep.delivered.count).toBe(2);
  });
  it("is reconstructed when every history is complete (and not inferred)", () => {
    expect(rep.committed.evidence).toBe("reconstructed");
  });
  it("cancelling work cannot raise the completion rate", () => {
    const without = analyseSprint(SPRINT, build().slice(0, 2), cls, NOW).completionRate.rateCount as number;
    const withCancel = rep.completionRate.rateCount as number;
    expect(withCancel).toBeGreaterThanOrEqual(0);
    expect(withCancel).toBeCloseTo(1 / 3);
    expect(without).toBeCloseTo(1 / 2);
  });
  it("burndown is drawn only from complete histories and ends where the carry-over is", () => {
    expect(rep.burndown.evidence).toBe("reconstructed");
    const last = rep.burndown.days[rep.burndown.days.length - 1];
    expect(last.remainingCount).toBe(rep.carryOver.count);
    expect(rep.burndown.days[0].remainingCount).toBe(rep.committed.count); // nothing is done yet at the instant the sprint starts
  });
  it("burndown refuses to draw when any member lacks a complete history", () => {
    const r = analyseSprint(SPRINT, [...build(), issue({ coverage: "partial" })], cls, NOW);
    expect(r.burndown).toMatchObject({ evidence: "incomplete", days: [] });
  });
  it("surfaces resolutions seen and unmapped statuses", () => {
    expect(rep.confidence.resolutionsSeen).toMatchObject({ Done: 2, "Won't Do": 1 });
    const r = analyseSprint(SPRINT, [issue({ status: [{ at: "2026-02-10T00:00:00.000Z", from: "To Do", to: "Mystery" }], currentStatus: "Mystery" })], cls, NOW);
    expect(r.confidence.unmappedStatuses).toEqual(["Mystery"]);
  });
  it("a running sprint is judged as of now and says so", () => {
    const r = analyseSprint({ ...SPRINT, state: "active", completeAt: null }, build(), cls, NOW);
    expect(r.runningSprint).toBe(true);
  });
});

describe("trend and predictability", () => {
  const closed = (id: number, rate: number) => ({ sprintId: id, name: `S${id}`, completeAt: "2026-02-15T00:00:00.000Z", committed: 10, completionRate: rate, scopeCreep: 0, carryOver: 1, evidence: "reconstructed" as const });
  it("needs three reliable closed sprints", () => {
    const base = analyseSprint(SPRINT, [issue()], cls, NOW);
    expect(trendOf([base, base]).predictability.value).toBeNull();
  });
  it("is 1 - stdev of the completion rate", () => {
    const rep = (p: ReturnType<typeof closed>) => ({ sprint: { ...SPRINT, id: p.sprintId, name: p.name }, committed: { count: 10 }, completionRate: { rateCount: p.completionRate, evidence: p.evidence }, scopeCreep: { count: 0 }, carryOver: { count: 1 } }) as never;
    const t = trendOf([closed(1, 0.8), closed(2, 0.8), closed(3, 0.8)].map(rep));
    expect(t.predictability.value).toBe(1);
    const t2 = trendOf([closed(1, 0.5), closed(2, 1), closed(3, 0.5), closed(4, 1)].map(rep));
    expect(t2.predictability.value).toBeCloseTo(0.75);
  });
});
