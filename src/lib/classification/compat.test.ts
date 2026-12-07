import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { analyseSprint, type IssueInput, type SprintInput } from "@/lib/performance/sprintAnalytics/metrics";
import { assessReadiness } from "@/lib/performance/releaseAnalytics/readiness";
import { analyse, type CoverageInput, type RefInput, type ReqInput } from "@/lib/quality/testcoverage/engine";
import { buildDistribution, type WorkloadIssue } from "@/lib/workload/distribution";
import { computeSquadCapacity, type CapacityInput } from "@/lib/capacity/calc";

// COMPATIBILITY BASELINE for the classification foundation. These fixtures run the EXISTING Phase 3 to 6 engines and pin their outputs. The
// classification resolver is not wired into any of them, so every number here must stay exactly as it is until an approved activation changes a
// metric policy on purpose. A failure here is a blocking regression, not a test to update.

const out: Record<string, unknown> = {};

describe("Phase 3 sprint analytics (scope = every issue that was in the sprint, whatever its type)", () => {
  const SPRINT: SprintInput = { id: 7, name: "S7", state: "closed", boardId: 1, startAt: "2026-02-01T00:00:00.000Z", endAt: "2026-02-15T00:00:00.000Z", completeAt: "2026-02-15T00:00:00.000Z" };
  const cats: Record<string, string> = { "To Do": "new", Done: "done" };
  let n = 0;
  const iss = (o: Partial<IssueInput> = {}): IssueInput => ({ jiraIssueId: String(++n), key: `T-${n}`, summary: null, projectKey: "T", createdAt: "2026-01-10T00:00:00.000Z", assigneeId: 1, coverage: "complete", sprintEvents: [{ historyId: "1", at: "2026-01-15T00:00:00.000Z", sprintId: 7, action: "added" }], currentInSprint: true, status: [], resolution: [], points: [], currentStatus: "To Do", currentPoints: null, ...o });
  const done = (at: string, r = "Done") => ({ status: [{ at, from: "To Do", to: "Done" }], resolution: [{ at, from: null, to: r }], currentStatus: "Done" });
  it("keeps the committed, completed, scope and carry-over figures", () => {
    // Four issue TYPES are deliberately mixed in by key prefix only: the engine takes no type input at all.
    const rep = analyseSprint(SPRINT, [
      iss({ currentPoints: 5, ...done("2026-02-10T00:00:00.000Z") }),
      iss({ currentPoints: 3 }),
      iss({ currentPoints: 2, ...done("2026-02-09T00:00:00.000Z", "Won't Do") }),
      iss({ currentPoints: 8, sprintEvents: [{ historyId: "9", at: "2026-02-05T00:00:00.000Z", sprintId: 7, action: "added" }], ...done("2026-02-12T00:00:00.000Z") }),
      iss({ currentPoints: 1, sprintEvents: [{ historyId: "2", at: "2026-01-15T00:00:00.000Z", sprintId: 7, action: "added" }, { historyId: "3", at: "2026-02-08T00:00:00.000Z", sprintId: 7, action: "removed" }], currentInSprint: false }),
    ], { categoryOf: (s) => cats[s] ?? null }, "2026-03-01T00:00:00.000Z");
    const got = { committed: [rep.committed.count, rep.committed.points], completed: [rep.completedCommitted.count, rep.completedCommitted.points], rate: [rep.completionRate.rateCount, rep.completionRate.ratePoints], added: [rep.addedAfterStart.count, rep.addedAfterStart.points], creep: [rep.scopeCreep.count, rep.scopeCreep.points], removed: rep.removed.count, carry: rep.carryOver.count, delivered: rep.delivered.count, issues: rep.issues.length, evidence: rep.committed.evidence };
    out.sprint = got;
    expect(got).toEqual({ committed: [4, 11], completed: [1, 5], rate: [1 / 3, 5 / 9], added: [1, 8], creep: [0.25, 0.727], removed: 1, carry: 1, delivered: 2, issues: 5, evidence: "reconstructed" });
  });
});

describe("Phase 3 release readiness", () => {
  const GOOD = { access: "granted", linked: true, overallStatus: "Pass", signoffs: [{ decision: "Approved" }], testTypes: [{ status: "Completed" }], exitCriteria: [{ result: "Met" }] } as never;
  const base = { scope: { total: 10, delivered: 8, cancelled: 2, notDone: 0, undetermined: 0 }, criticalOpen: 0, visibility: "full" as const, qa: GOOD, freshness: { syncAgeHours: 3, maxAgeHours: 36 }, versionDataStale: false };
  it("keeps the verdicts and the cancelled-out-of-denominator rule", () => {
    const ready = assessReadiness(base);
    const atRisk = assessReadiness({ ...base, scope: { total: 10, delivered: 6, cancelled: 2, notDone: 2, undetermined: 0 } });
    const blocked = assessReadiness({ ...base, criticalOpen: 1 });
    const unknown = assessReadiness({ ...base, qa: { access: "granted", linked: false } as never });
    out.readiness = [ready.verdict, atRisk.verdict, blocked.verdict, unknown.verdict];
    expect([ready.verdict, atRisk.verdict, blocked.verdict, unknown.verdict]).toEqual(["ready", "at_risk", "blocked", "unknown"]);
    expect(ready.factors.find((f) => f.id === "scope")!.detail).toMatch(/8 of 8 issues delivered \(2 cancelled excluded\)/);
  });
});

describe("Phase 6 requirement coverage (the engine receives ALREADY-ELIGIBLE requirements from its loader)", () => {
  const req = (key: string, o: Partial<ReqInput> = {}): ReqInput => ({ key, summary: key, projectKey: "P", issueType: "Story", status: "In Progress", assigneeId: 1, assigneeName: "A", squad: "Alpha", deleted: false, delivery: "not_done", fixVersions: [], ...o });
  const ref = (subjectKey: string, sourceKey: string, kind: RefInput["kind"], state: RefInput["state"]): RefInput => ({ subjectKey, sourceKey, kind, state, executedAt: null, linkType: "Test", visible: true });
  const complete = { status: "complete" as const, lastSuccessAt: new Date("2026-11-06T06:00:00Z") };
  const base = (o: Partial<CoverageInput> = {}): CoverageInput => ({ asOf: new Date("2026-11-06T12:00:00Z"), requirementGap: null, defectLinkGap: null, release: null, requirements: [], refs: [], links: complete, executions: complete, snapshots: { restricted: false, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: true, trend: { restricted: false, points: [] }, ...o });
  it("keeps the denominator, buckets and design/execution coverage", () => {
    const a = analyse(base({
      requirements: [req("P-1"), req("P-2"), req("P-3"), req("P-4"), req("P-5", { deleted: true }), req("P-6", { delivery: "cancelled" }), req("P-7", { issueType: "Task" })],
      refs: [ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "E-1", "test_execution", "executed"), ref("P-2", "E-2", "test_execution", "planned"), ref("P-3", "T-3", "test_case", "unknown"), ref("P-6", "T-6", "test_case", "unknown")],
    }));
    const r = a.summary.requirements;
    const got = { eligible: r.eligible, excluded: r.excluded, buckets: r.buckets, design: r.design.value, execution: r.execution.value };
    out.coverage = got;
    // P-7 is a Task handed to the engine by its caller, so the engine counts it: WHO is eligible is the loader's decision, which this PR leaves alone.
    expect(got).toEqual({ eligible: 5, excluded: { deleted: 1, cancelled: 1 }, buckets: { noEvidence: 2, plannedOnly: 2, executed: 1 }, design: { status: "ok", value: 2 / 5 }, execution: { status: "ok", value: 1 / 5 } });
  });
});

describe("Phase 4 workload distribution (only the WIP-excluded type list is applied, by the loader)", () => {
  let n = 0;
  const iss = (o: Partial<WorkloadIssue> = {}): WorkloadIssue => ({ key: `X-${++n}`, assigneeId: 1, squad: "Alpha", project: "X", priority: "High", type: "Story", status: "In Progress", workflow: "in_progress", excluded: false, wipExcluded: false, points: 3, created: "2026-03-20", resolved: null, sprint: "S1", blocked: false, ...o });
  it("keeps active, WIP and squad totals", () => {
    const r = buildDistribution([iss(), iss({ type: "Epic", wipExcluded: true }), iss({ squad: "Beta", type: "Task" }), iss({ excluded: true, workflow: "backlog" }), iss({ workflow: "done", resolved: "2026-03-25" })], { asOf: "2026-03-30" });
    const got = { active: r.active.issues, wip: r.active.wip.issues, scope: r.scope, squads: r.bySquad.map((s) => [s.name, s.issues]) };
    out.workload = got;
    expect(got).toEqual({ active: 3, wip: 2, scope: { issues: 4, cancelledExcluded: 1 }, squads: [["Alpha", 2], ["Beta", 1]] });
  });
});

describe("Phase 4 capacity (people and schedules; no issue types involved)", () => {
  it("keeps delivery hours for a full-time member over ten weekdays", () => {
    const input: CapacityInput = { squad: "Alpha", period: { start: "2026-03-02", end: "2026-03-13" }, memberships: [{ id: 1, jiraUserId: 1, squad: "Alpha", allocationPct: 100, validFrom: "2026-01-01", validTo: null, source: "manual" } as never], schedules: [{ id: 2, jiraUserId: 1, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: "ID", validFrom: "2026-01-01", validTo: null } as never], holidays: {}, leave: {}, adjustments: [] };
    const c = computeSquadCapacity(input);
    out.capacity = c.totals;
    expect(c.totals).toMatchObject({ members: 1, knownMembers: 1, unknownMembers: 0, availableDays: 10, availableHours: 80, deliveryHours: 80 });
  });
});

it("writes the captured figures (baseline capture helper)", () => {
  if (process.env.WRITE_COMPAT_BASELINE) writeFileSync(process.env.WRITE_COMPAT_BASELINE, JSON.stringify(out, null, 1));
});
