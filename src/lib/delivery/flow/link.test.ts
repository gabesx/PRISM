import { describe, expect, it } from "vitest";
import { aggregateFlow, filterChanges, firstQualifyingReview, linkChange, pageParams, paginate, sortChanges, type ChangeInput, type FlowDeployment, type FlowEvent, type FlowIncident } from "./link";

const T = (h: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, 0) + h * 3_600_000);
const OKAV = { ok: true } as const;
const env = { production: ["production"], nonProduction: ["staging"] };

function input(over: Partial<ChangeInput> = {}): ChangeInput {
  return {
    pr: { id: 1, repositoryId: 1, repository: "acme/web", number: 7, title: "T", authorHandle: "alice", state: "merged", headSha: "h1", mergeCommitSha: "m1", createdAt: T(0), mergedAt: T(10), evidence: "observed" },
    events: [{ kind: "opened", actorHandle: "alice", actorIsBot: false, reviewState: null, occurredAt: T(0) }, { kind: "review_submitted", actorHandle: "bob", actorIsBot: false, reviewState: "approved", occurredAt: T(4) }],
    commitShas: ["c1", "c2"], issueLinks: [{ issueKey: "ABC-1", jiraKnown: true, evidence: "explicit" }],
    runs: [{ externalId: "r1", runAttempt: 1, workflowName: "ci", headSha: "m1", status: "completed", conclusion: "success", completedAt: T(11) }],
    deployments: [], incidents: new Map(), availability: { events: OKAV, pipelines: OKAV, deployments: OKAV, incidents: OKAV }, env, ...over,
  };
}
const dep = (id: number, environmentRaw: string, shas: string[], statuses: [string, number][], links: FlowDeployment["incidentLinks"] = []): FlowDeployment => ({ id, environmentRaw, createdAt: T(12), statuses: statuses.map(([state, h]) => ({ state, occurredAt: T(h) })), commits: shas.map((sha) => ({ sha, evidence: "direct_sha" })), incidentLinks: links });

describe("linkChange", () => {
  it("links every stage with evidence and measures each duration", () => {
    const c = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["success", 30]])] }));
    expect(c.stages.issue.status).toBe("present");
    expect(c.stages.review).toMatchObject({ status: "present", at: T(4).toISOString() });
    expect(c.stages.deployment).toMatchObject({ status: "present", at: T(30).toISOString(), source: "deployment:5" });
    expect(c.durations.openToReview).toEqual({ status: "ok", value: 4 });
    expect(c.durations.reviewToMerge).toEqual({ status: "ok", value: 6 });
    expect(c.durations.mergeToCi).toEqual({ status: "ok", value: 1 });
    expect(c.durations.mergeToProduction).toEqual({ status: "ok", value: 20 });
  });
  it("squash merge: the deployment carries the merge commit, not the PR's own commits", () => {
    const c = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["success", 30]])], commitShas: ["c1"] }));
    expect(c.stages.deployment.status).toBe("present");
  });
  it("one deployment carrying several of the PR's commits is one deployment, the first success is used", () => {
    const c = linkChange(input({ deployments: [dep(5, "production", ["c1", "c2", "m1"], [["pending", 20], ["success", 31], ["success", 40]])] }));
    expect(c.stages.deployment).toMatchObject({ status: "present", at: T(31).toISOString() });
    expect(c.stages.deployment.note).toBeNull();
  });
  it("a non-production deployment is ignored and the change shows no production deployment", () => {
    const c = linkChange(input({ deployments: [dep(6, "staging", ["m1"], [["success", 14]])] }));
    expect(c.stages.deployment.status).toBe("missing");
    expect(c.stages.deployment.note).toMatch(/non-production/);
    expect(c.durations.mergeToProduction).toMatchObject({ status: "unknown", code: "no_production_deployment" });
  });
  it("an unclassified environment is not production either", () => {
    const c = linkChange(input({ deployments: [dep(6, "prod-ish", ["m1"], [["success", 14]])] }));
    expect(c.stages.deployment.status).toBe("missing");
  });
  it("a missing deployment is explicit and never filled from the merge time", () => {
    const c = linkChange(input());
    expect(c.stages.deployment).toMatchObject({ status: "missing", at: null });
    expect(c.durations.mergeToProduction.status).toBe("unknown");
  });
  it("a production deployment without a success status is disconnected with an unknown time", () => {
    const c = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["failure", 20]])] }));
    expect(c.stages.deployment).toMatchObject({ status: "disconnected", at: null });
    expect(c.durations.mergeToProduction).toMatchObject({ status: "unknown", code: "deployment_time_unknown" });
  });
  it("no configured production environment makes the deployment stage unavailable", () => {
    const c = linkChange(input({ env: { production: [], nonProduction: [] }, deployments: [dep(5, "production", ["m1"], [["success", 30]])] }));
    expect(c.stages.deployment.status).toBe("unavailable");
  });
  it("a deployment that predates the merge does not produce a negative duration", () => {
    const c = linkChange(input({ deployments: [dep(5, "production", ["h1"], [["success", 2]])] }));
    expect(c.durations.mergeToProduction).toMatchObject({ status: "unknown", code: "deployment_before_merge" });
  });
  it("a qualifying incident link gives incident and recovery; an unresolved incident is censored, not zero", () => {
    const inc: FlowIncident = { id: 9, source: "pd", externalId: "P1", openedAt: T(40), resolvedAt: null };
    const c = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["success", 30]], [{ incidentId: 9, evidence: "explicit_link", qualifying: true }])], incidents: new Map([[9, inc]]) }));
    expect(c.stages.incident.status).toBe("present");
    expect(c.recovery).toEqual({ incidentRef: "incident:pd/P1", hours: null, censored: true });
    const resolved = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["success", 30]], [{ incidentId: 9, evidence: "explicit_link", qualifying: true }])], incidents: new Map([[9, { ...inc, resolvedAt: T(46) }]]) }));
    expect(resolved.recovery).toEqual({ incidentRef: "incident:pd/P1", hours: 6, censored: false });
  });
  it("a time-window incident candidate is shown but does not qualify", () => {
    const inc: FlowIncident = { id: 9, source: "pd", externalId: "P1", openedAt: T(40), resolvedAt: null };
    const c = linkChange(input({ deployments: [dep(5, "production", ["m1"], [["success", 30]], [{ incidentId: 9, evidence: "time_window_candidate", qualifying: false }])], incidents: new Map([[9, inc]]) }));
    expect(c.stages.incident.status).toBe("missing");
    expect(c.stages.incident.note).toMatch(/candidate/);
    expect(c.recovery).toBeNull();
  });
  it("without incident coverage the incident stage is unavailable, not 'no incident'", () => {
    const c = linkChange(input({ availability: { events: OKAV, pipelines: OKAV, deployments: OKAV, incidents: { ok: false, reason: "No incident source is connected." } } }));
    expect(c.stages.incident).toMatchObject({ status: "unavailable", note: "No incident source is connected." });
  });
  it("an issue key that matches no known Jira issue is disconnected, no key is missing", () => {
    expect(linkChange(input({ issueLinks: [{ issueKey: "ZZ-9", jiraKnown: false, evidence: "branch_name" }] })).stages.issue.status).toBe("disconnected");
    expect(linkChange(input({ issueLinks: [] })).stages.issue.status).toBe("missing");
  });
  it("a PR without CI shows CI as missing; unavailable when pipelines were never fetched; a CI failure is not an incident", () => {
    const none = linkChange(input({ runs: [] }));
    expect(none.stages.ci.status).toBe("missing");
    expect(none.durations.mergeToCi.status).toBe("unknown");
    const na = linkChange(input({ runs: [], availability: { events: OKAV, pipelines: { ok: false, reason: "no pipelines" }, deployments: OKAV, incidents: OKAV } }));
    expect(na.stages.ci.status).toBe("unavailable");
    const failed = linkChange(input({ runs: [{ externalId: "r1", runAttempt: 1, workflowName: "ci", headSha: "m1", status: "completed", conclusion: "failure", completedAt: T(11) }] }));
    expect(failed.stages.ci.conclusion).toBe("failure");
    expect(failed.stages.incident.status).toBe("missing");
    expect(failed.recovery).toBeNull();
  });
  it("uses only the latest attempt of a run", () => {
    const c = linkChange(input({ runs: [{ externalId: "r1", runAttempt: 1, workflowName: "ci", headSha: "m1", status: "completed", conclusion: "failure", completedAt: T(11) }, { externalId: "r1", runAttempt: 2, workflowName: "ci", headSha: "m1", status: "completed", conclusion: "success", completedAt: T(12) }] }));
    expect(c.stages.ci.conclusion).toBe("success");
  });
  it("CI that ran only on the PR head gives no merge-to-CI duration", () => {
    const c = linkChange(input({ runs: [{ externalId: "r1", runAttempt: 1, workflowName: "ci", headSha: "h1", status: "completed", conclusion: "success", completedAt: T(3) }] }));
    expect(c.stages.ci.status).toBe("present");
    expect(c.durations.mergeToCi).toMatchObject({ status: "unknown", code: "no_post_merge_ci" });
  });
  it("an unmerged PR has no merge-based duration", () => {
    const c = linkChange(input({ pr: { ...input().pr, state: "open", mergedAt: null } }));
    expect(c.stages.merge.status).toBe("missing");
    expect(c.durations.reviewToMerge).toMatchObject({ code: "not_merged" });
    expect(c.durations.openToReview.status).toBe("ok");
  });
  it("is deterministic", () => {
    expect(JSON.stringify(linkChange(input()))).toBe(JSON.stringify(linkChange(input())));
  });
});

describe("firstQualifyingReview", () => {
  const pr = { authorHandle: "Alice", createdAt: T(0) };
  const ev = (kind: string, actor: string | null, h: number, extra: Partial<FlowEvent> = {}): FlowEvent => ({ kind, actorHandle: actor, actorIsBot: false, reviewState: null, occurredAt: T(h), ...extra });
  it("ignores the author, bots, unknown actors, dismissed reviews and earlier events", () => {
    const r = firstQualifyingReview(pr, [ev("commented", "alice", 1), ev("review_submitted", "dependabot", 2, { actorIsBot: true }), ev("commented", null, 2), ev("review_submitted", "bob", 3, { reviewState: "dismissed" }), ev("commented", "carol", 5), ev("commented", "dan", 4)]);
    expect(r?.actorHandle).toBe("dan");
  });
  it("is null when nobody else reviewed", () => expect(firstQualifyingReview(pr, [ev("commented", "ALICE", 2)])).toBeNull());
});

describe("aggregates", () => {
  it("reports median, p90, n and exclusions by reason", () => {
    const merged = [1, 2, 3, 4].map((h) => linkChange(input({ pr: { ...input().pr, id: h, number: h, mergedAt: T(10) }, events: [{ kind: "review_submitted", actorHandle: "bob", actorIsBot: false, reviewState: "approved", occurredAt: T(h) }] })));
    const open = linkChange(input({ pr: { ...input().pr, id: 9, number: 9, state: "open", mergedAt: null }, events: [] }));
    const a = aggregateFlow([...merged, open]);
    expect(a.changes).toBe(5);
    expect(a.leadTime.openToReview).toMatchObject({ n: 4, median: 2.5, p90: 4, excludedTotal: 1, excluded: { no_qualifying_review: 1 } });
    expect(a.leadTime.mergeToProduction).toMatchObject({ n: 0, median: null, excluded: { no_production_deployment: 4, not_merged: 1 } });
    expect(a.leadTime.mergeToProduction.reason).toMatch(/No change has evidence/);
    expect(a.stages.deployment.missing).toBe(5);
    expect(a.stages.review.unavailable).toBe(1);
  });
  it("an empty cohort has no values and says why", () => {
    const a = aggregateFlow([]);
    expect(a.leadTime.openToReview).toMatchObject({ n: 0, median: null, reason: "No changes in this period." });
  });
});

describe("paging and filtering", () => {
  const cs = [1, 2, 3].map((i) => linkChange(input({ pr: { ...input().pr, id: i, number: i, createdAt: T(i) } })));
  it("defaults to 50, caps at 100 and tolerates junk", () => {
    expect(pageParams(new URLSearchParams())).toEqual({ page: 1, pageSize: 50 });
    expect(pageParams(new URLSearchParams("page=2&pageSize=500"))).toEqual({ page: 2, pageSize: 100 });
    expect(pageParams(new URLSearchParams("page=-1&pageSize=x"))).toEqual({ page: 1, pageSize: 50 });
  });
  it("orders newest first and slices after filtering", () => {
    const s = sortChanges(cs);
    expect(s.map((c) => c.number)).toEqual([3, 2, 1]);
    expect(paginate(s, 2, 2)).toMatchObject({ total: 3, rows: [expect.objectContaining({ number: 1 })] });
    expect(filterChanges(cs, { stage: "deployment", status: "missing" })).toHaveLength(3);
    expect(filterChanges(cs, { stage: "review", status: "missing" })).toHaveLength(0);
  });
});
