import { describe, expect, it } from "vitest";
import {
  analyzeDora, bucketSlots, bucketStart, DEFINITIONS, NO_INCIDENT_REASON, NO_PRODUCTION_REASON,
  type CommitInput, type DeploymentInput, type DoraInput, type IncidentInput, type IncidentLinkInput, type RepoInput,
} from "./engine";

const T = (s: string) => new Date(`${s}Z`);
const PERIOD = { from: T("2026-03-01T00:00:00"), to: T("2026-04-01T00:00:00") };
const ASOF = T("2026-04-02T00:00:00");

const repo = (o: Partial<RepoInput> = {}): RepoInput => ({ id: 1, name: "org/api", squad: null, deployments: "full", incidents: "full", commits: "full", pullRequests: "full", deploymentsWindow: { from: null, to: null }, ...o });
let depSeq = 100;
const dep = (o: Partial<DeploymentInput> & { success?: string; fail?: string; error?: string }): DeploymentInput => {
  const { success, fail, error, ...rest } = o;
  const statuses = [{ state: "in_progress", at: T("2026-03-05T09:00:00") }];
  if (success) statuses.push({ state: "success", at: T(success) });
  if (fail) statuses.push({ state: "failure", at: T(fail) });
  if (error) statuses.push({ state: "error", at: T(error) });
  return { id: ++depSeq, repositoryId: 1, externalId: `d${depSeq}`, service: null, environmentRaw: "production", sha: "dep-sha", createdAt: T("2026-03-05T09:00:00"), rollbackOfExternalId: null, statuses, commits: [], ...rest };
};
const commit = (sha: string, at: string, o: Partial<CommitInput> = {}): CommitInput => ({ repositoryId: 1, sha, committedAt: T(at), subject: `change ${sha}`, authorHandle: "dev1", ...o });
const input = (o: Partial<DoraInput> = {}): DoraInput => ({
  period: PERIOD, asOf: ASOF, bucket: "week", env: { production: ["production"], nonProduction: ["staging"] }, repos: [repo()],
  deployments: [], commits: [], pullRequests: [], incidents: [], links: [], truncated: false, ...o,
});
const val = <V,>(m: { value: { status: string } & Partial<{ value: V }> }) => (m.value.status === "ok" ? (m.value as { value: V }).value : null);

describe("buckets", () => {
  it("weeks start on Monday and months on the first, in UTC", () => {
    expect(bucketStart(T("2026-03-04T23:59:59"), "week")).toBe("2026-03-02");
    expect(bucketStart(T("2026-03-08T00:00:00"), "week")).toBe("2026-03-02");
    expect(bucketStart(T("2026-03-31T23:59:59"), "month")).toBe("2026-03-01");
    expect(bucketStart(T("2026-03-31T23:59:59"), "day")).toBe("2026-03-31");
  });
  it("marks edge buckets partial and covers the half-open period", () => {
    const s = bucketSlots(PERIOD, "week");
    expect(s[0]).toEqual({ start: "2026-02-23", partial: true });
    expect(s[s.length - 1].start).toBe("2026-03-30");
    expect(bucketSlots(PERIOD, "month")).toEqual([{ start: "2026-03-01", partial: false }]);
    expect(bucketSlots(PERIOD, "day")).toHaveLength(31);
  });
});

describe("production setting and coverage", () => {
  it("is Unavailable, not zero, when no environment is production", () => {
    const a = analyzeDora(input({ env: { production: [], nonProduction: ["staging"] }, deployments: [dep({ success: "2026-03-06T10:00:00" })] }));
    for (const m of [a.frequency, a.leadTime, a.changeFailureRate, a.recovery]) {
      expect(m.value).toEqual({ status: "unknown", reason: NO_PRODUCTION_REASON });
      expect(m.evidence).toBe("unavailable");
    }
  });
  it("returns Unknown (never zero) for empty data without coverage, and a real zero with coverage", () => {
    const none = analyzeDora(input({ repos: [repo({ deployments: "none" })] }));
    expect(none.frequency.value.status).toBe("unknown");
    const zero = analyzeDora(input());
    expect(val<{ count: number }>(zero.frequency)?.count).toBe(0);
    expect(zero.frequency.evidence).toBe("observed");
    expect(zero.leadTime.value.status).toBe("unknown");
    expect(zero.changeFailureRate.value.status).toBe("unknown");
  });
  it("partial coverage shows the value as incomplete and states the covered window", () => {
    const a = analyzeDora(input({ repos: [repo({ deployments: "partial", deploymentsWindow: { from: T("2026-03-10T00:00:00"), to: T("2026-03-31T00:00:00") } })], deployments: [dep({ success: "2026-03-12T10:00:00" })] }));
    expect(val<{ count: number }>(a.frequency)?.count).toBe(1);
    expect(a.frequency.evidence).toBe("incomplete");
    expect(a.frequency.notes.join(" ")).toContain("2026-03-10 to 2026-03-31");
  });
  it("a row cap downgrades evidence to incomplete", () => {
    const a = analyzeDora(input({ truncated: true, deployments: [dep({ success: "2026-03-12T10:00:00" })] }));
    expect(a.frequency.evidence).toBe("incomplete");
    expect(a.truncated).toBe(true);
  });
});

describe("deployment frequency", () => {
  it("counts production deployments by first success, several per day and per service, half-open at the boundaries", () => {
    const a = analyzeDora(input({
      deployments: [
        dep({ service: "web", success: "2026-03-06T10:00:00" }),
        dep({ service: "web", success: "2026-03-06T15:00:00" }),
        dep({ service: "worker", success: "2026-03-06T16:00:00" }),
        dep({ success: "2026-03-01T00:00:00" }), // first instant: in
        dep({ success: "2026-04-01T00:00:00" }), // end instant: out
        dep({ success: "2026-02-28T23:59:59" }), // before: out
      ],
    }));
    const f = val<import("./engine").FrequencyValue>(a.frequency);
    expect(f?.count).toBe(4);
    expect(f?.byRepository.find((r) => r.service === "web")?.count).toBe(2);
    expect(f?.perBucket.reduce((n, b) => n + b.count, 0)).toBe(4);
  });
  it("uses the FIRST success, ignoring later repeats", () => {
    const d = dep({ success: "2026-03-06T10:00:00" });
    d.statuses.push({ state: "success", at: T("2026-04-02T10:00:00") });
    expect(val<{ count: number }>(analyzeDora(input({ deployments: [d] })).frequency)?.count).toBe(1);
  });
  it("never counts failed or error deployments, non-production, or unknown environments; reports them", () => {
    const a = analyzeDora(input({
      deployments: [
        dep({ fail: "2026-03-06T10:00:00" }), dep({ error: "2026-03-07T10:00:00" }),
        dep({ environmentRaw: "staging", success: "2026-03-08T10:00:00" }),
        dep({ environmentRaw: "preview-1", success: "2026-03-08T11:00:00" }),
        dep({ environmentRaw: "preview-2", success: "2026-03-08T12:00:00" }),
        dep({ success: "2026-03-09T10:00:00" }),
      ],
    }));
    expect(val<{ count: number }>(a.frequency)?.count).toBe(1);
    expect(a.frequency.counts).toMatchObject({ failed: 2, nonProduction: 1, unknownEnvironment: 2 });
    expect(a.frequency.notes.join(" ")).toContain("Excluded: 2 deployments in environments not classified");
  });
  it("reports a deployment with no terminal status as incomplete and does not count it (missing deployment records are Unknown, not success)", () => {
    const a = analyzeDora(input({ deployments: [dep({}), dep({ success: "2026-03-09T10:00:00" })] }));
    expect(val<{ count: number }>(a.frequency)?.count).toBe(1);
    expect(a.frequency.counts.incomplete).toBe(1);
    expect(a.changeFailureRate.eligibleAll).toBe(1);
  });
  it("flags rollbacks (only when the source says so) and still counts them as deployments", () => {
    const a = analyzeDora(input({ deployments: [dep({ success: "2026-03-09T10:00:00", rollbackOfExternalId: "d1" }), dep({ success: "2026-03-10T10:00:00" })] }));
    const f = val<{ count: number; rollbacks: number }>(a.frequency);
    expect(f).toMatchObject({ count: 2, rollbacks: 1 });
    expect(a.rows.deployments.filter((r) => r.rollbackOfExternalId)).toHaveLength(1);
  });
  it("a success followed by a later failure is a failed deployment, not frequency", () => {
    const d = dep({ success: "2026-03-09T10:00:00", fail: "2026-03-09T11:00:00" });
    const a = analyzeDora(input({ deployments: [d] }));
    expect(val<{ count: number }>(a.frequency)?.count).toBe(0);
    expect(a.changeFailureRate.failedDeployments).toBe(1);
  });
});

describe("change lead time", () => {
  const prDeploy = (commits: { sha: string; evidence: string }[], success = "2026-03-10T12:00:00") => dep({ success, commits });
  it("a PR starts at its earliest commit and ends at the first production success carrying any commit; multiple commits per deployment", () => {
    const a = analyzeDora(input({
      commits: [commit("c1", "2026-03-09T08:00:00"), commit("c2", "2026-03-09T10:00:00"), commit("m1", "2026-03-10T09:00:00")],
      pullRequests: [{ id: 1, repositoryId: 1, number: 7, title: "feat", authorHandle: "dev1", mergeCommitSha: "m1", commitShas: ["c1", "c2"] }],
      deployments: [prDeploy([{ sha: "m1", evidence: "direct_sha" }, { sha: "other", evidence: "direct_sha" }])],
    }));
    const l = val<import("./engine").LeadTimeValue>(a.leadTime);
    expect(l?.n).toBe(1);
    expect(l?.medianHours).toBe(28); // 03-09 08:00 -> 03-10 12:00
    expect(a.leadTime.evidence).toBe("observed");
    expect(a.rows.changes[0]).toMatchObject({ kind: "pull_request", ref: "#7", status: "included", evidence: "observed" });
  });
  it("never uses PR merged_at: a merged PR with no deployment is excluded and counted, not zero", () => {
    const a = analyzeDora(input({
      commits: [commit("c1", "2026-03-09T08:00:00"), commit("c9", "2026-03-09T09:00:00"), commit("m9", "2026-03-10T09:00:00")],
      pullRequests: [{ id: 2, repositoryId: 1, number: 8, title: "x", authorHandle: null, mergeCommitSha: "m9", commitShas: ["c9"] }],
      deployments: [prDeploy([{ sha: "c1", evidence: "direct_sha" }])],
    }));
    expect(a.leadTime.counts.notDeployed).toBe(1);
    expect(a.leadTime.counts.included).toBe(1);
    expect(a.rows.changes.find((c) => c.ref === "#8")).toMatchObject({ status: "not_deployed", hours: null });
    expect(a.leadTime.notes.join(" ")).toContain("not yet deployed or with the association missing");
  });
  it("squash merge without stored PR commits uses the merge commit time and is marked reconstructed", () => {
    const a = analyzeDora(input({
      commits: [commit("sq", "2026-03-10T00:00:00")],
      pullRequests: [{ id: 3, repositoryId: 1, number: 9, title: "squash", authorHandle: null, mergeCommitSha: "sq", commitShas: [] }],
      deployments: [prDeploy([{ sha: "sq", evidence: "direct_sha" }], "2026-03-10T06:00:00")],
    }));
    expect(val<{ medianHours: number }>(a.leadTime)?.medianHours).toBe(6);
    expect(a.leadTime.evidence).toBe("reconstructed");
    expect(a.rows.changes[0].note).toContain("squash hides the original commit times");
  });
  it("squash merge WITH stored PR commits uses the PR's own commits for the start", () => {
    const a = analyzeDora(input({
      commits: [commit("orig", "2026-03-08T00:00:00"), commit("sq", "2026-03-10T00:00:00")],
      pullRequests: [{ id: 3, repositoryId: 1, number: 9, title: "squash", authorHandle: null, mergeCommitSha: "sq", commitShas: ["orig"] }],
      deployments: [prDeploy([{ sha: "sq", evidence: "direct_sha" }], "2026-03-10T06:00:00")],
    }));
    expect(val<{ medianHours: number }>(a.leadTime)?.medianHours).toBe(54);
    expect(a.leadTime.evidence).toBe("observed");
  });
  it("compare_range associations are reconstructed", () => {
    const a = analyzeDora(input({ commits: [commit("b1", "2026-03-10T00:00:00")], deployments: [prDeploy([{ sha: "b1", evidence: "compare_range" }], "2026-03-10T03:00:00")] }));
    expect(a.rows.changes[0]).toMatchObject({ kind: "commit", endEvidence: "reconstructed", evidence: "reconstructed" });
    expect(a.leadTime.evidence).toBe("reconstructed");
  });
  it("takes the earliest production success among several deployments and ignores staging and failed ones", () => {
    const a = analyzeDora(input({
      commits: [commit("b1", "2026-03-10T00:00:00")],
      deployments: [
        dep({ environmentRaw: "staging", success: "2026-03-10T01:00:00", commits: [{ sha: "b1", evidence: "direct_sha" }] }),
        dep({ fail: "2026-03-10T02:00:00", commits: [{ sha: "b1", evidence: "direct_sha" }] }),
        dep({ success: "2026-03-11T00:00:00", commits: [{ sha: "b1", evidence: "direct_sha" }] }),
        dep({ success: "2026-03-12T00:00:00", commits: [{ sha: "b1", evidence: "direct_sha" }] }),
      ],
    }));
    expect(val<{ medianHours: number }>(a.leadTime)?.medianHours).toBe(24);
  });
  it("a cherry-pick (different sha) is not associated; reverts are flagged and excluded", () => {
    const a = analyzeDora(input({
      commits: [commit("orig", "2026-03-09T00:00:00"), commit("rv", "2026-03-09T01:00:00", { subject: 'Revert "feat: x"' })],
      deployments: [prDeploy([{ sha: "orig-cherry", evidence: "direct_sha" }, { sha: "rv", evidence: "direct_sha" }])],
    }));
    expect(a.leadTime.counts).toMatchObject({ notDeployed: 1, reverts: 1, included: 0 });
    expect(a.leadTime.value.status).toBe("unknown");
    expect(a.rows.changes.map((c) => c.status).sort()).toEqual(["not_deployed", "reverted"]);
  });
  it("a deployed sha with no stored commit record is not a change, and a deploy before the commit is not used", () => {
    const a = analyzeDora(input({
      commits: [commit("late", "2026-03-11T00:00:00")],
      deployments: [prDeploy([{ sha: "late", evidence: "direct_sha" }, { sha: "ghost", evidence: "direct_sha" }], "2026-03-10T00:00:00")],
    }));
    expect(a.leadTime.counts.invalidOrder).toBe(1);
    expect(a.rows.changes).toHaveLength(1);
  });
  it("changes deployed after the period are counted apart, not as zero; histogram and p90 are nearest rank", () => {
    const commits: CommitInput[] = [];
    const prDeps: DeploymentInput[] = [];
    for (let i = 1; i <= 10; i++) { commits.push(commit(`k${i}`, "2026-03-10T00:00:00")); prDeps.push(prDeploy([{ sha: `k${i}`, evidence: "direct_sha" }], new Date(Date.parse("2026-03-10T00:00:00Z") + i * 3_600_000).toISOString().replace("Z", ""))); }
    commits.push(commit("later", "2026-03-31T00:00:00"));
    prDeps.push(prDeploy([{ sha: "later", evidence: "direct_sha" }], "2026-04-02T00:00:00"));
    const a = analyzeDora(input({ commits, deployments: prDeps }));
    const l = val<import("./engine").LeadTimeValue>(a.leadTime);
    expect(l).toMatchObject({ n: 10, medianHours: 5.5, p90Hours: 9 });
    expect(l?.histogram.reduce((n, b) => n + b.count, 0)).toBe(10);
    expect(l?.histogram.find((b) => b.label === "1-4 h")?.count).toBe(3);
    expect(a.leadTime.counts.deployedOutsidePeriod).toBe(1);
  });
  it("is Unknown when commit data was never collected", () => {
    const a = analyzeDora(input({ repos: [repo({ commits: "none", pullRequests: "none" })] }));
    expect(a.leadTime.value.status).toBe("unknown");
  });
});

describe("change failure rate", () => {
  const f1 = dep({ fail: "2026-03-06T10:00:00" });
  const s1 = dep({ success: "2026-03-07T10:00:00" });
  const s2 = dep({ success: "2026-03-08T10:00:00" });
  const s3 = dep({ success: "2026-03-09T10:00:00" });
  const inc = (id: number, o: Partial<IncidentInput> = {}): IncidentInput => ({ id, title: `inc ${id}`, severity: "sev2", status: "resolved", openedAt: T("2026-03-08T10:00:00"), resolvedAt: T("2026-03-08T14:00:00"), ...o });
  const link = (incidentId: number, deploymentId: number, evidence = "explicit_link", qualifying = true): IncidentLinkInput => ({ incidentId, deploymentId, evidence, qualifying });

  it("is Unknown with the stated reason when incidents have no coverage, but still shows failed deployments", () => {
    for (const status of ["none", "none"] as const) {
      const a = analyzeDora(input({ repos: [repo({ incidents: status })], deployments: [f1, s1] }));
      expect(a.changeFailureRate.value).toEqual({ status: "unknown", reason: NO_INCIDENT_REASON });
      expect(a.changeFailureRate.failedDeployments).toBe(1);
      expect(a.recovery.value).toEqual({ status: "unknown", reason: NO_INCIDENT_REASON });
    }
  });
  it("computes 0% legitimately when incident coverage exists and nothing failed or is linked", () => {
    const a = analyzeDora(input({ deployments: [s1, s2] }));
    const v = val<import("./engine").CfrValue>(a.changeFailureRate);
    expect(v).toMatchObject({ rate: 0, failures: 0, eligible: 2, incidentLinkCount: 0 });
    expect(v?.evidenceNote).toContain("no deployment in the period is linked to an incident");
  });
  it("counts failed deployments and qualifying incident links, separately by cause and never twice", () => {
    const a = analyzeDora(input({
      deployments: [f1, s1, s2, s3],
      incidents: [inc(1), inc(2), inc(3)],
      links: [link(1, f1.id), link(2, s1.id, "source_reference"), link(3, s2.id, "time_window_candidate", false)],
    }));
    const v = val<import("./engine").CfrValue>(a.changeFailureRate);
    expect(v).toMatchObject({ failures: 2, eligible: 4, rate: 0.5, byCause: { failedDeployment: 0, incidentLinked: 1, both: 1 } });
    expect(a.changeFailureRate.counts.candidatesNotCounted).toBe(1);
    expect(a.rows.candidates).toHaveLength(1);
    expect(v?.byRepository).toHaveLength(1);
  });
  it("a link flagged qualifying but with window-candidate evidence is not trusted", () => {
    const a = analyzeDora(input({ deployments: [s1], incidents: [inc(1)], links: [link(1, s1.id, "time_window_candidate", true)] }));
    expect(val<import("./engine").CfrValue>(a.changeFailureRate)?.failures).toBe(0);
  });
  it("excludes incomplete and non-production deployments from the denominator", () => {
    const a = analyzeDora(input({ deployments: [dep({}), dep({ environmentRaw: "staging", fail: "2026-03-06T10:00:00" }), s1] }));
    expect(val<import("./engine").CfrValue>(a.changeFailureRate)).toMatchObject({ eligible: 1, failures: 0 });
  });
  it("leaves repositories without incident coverage out and says so", () => {
    const a = analyzeDora(input({
      repos: [repo(), repo({ id: 2, name: "org/web", incidents: "none" })],
      deployments: [s1, dep({ repositoryId: 2, fail: "2026-03-06T10:00:00" })],
    }));
    expect(val<import("./engine").CfrValue>(a.changeFailureRate)?.eligible).toBe(1);
    expect(a.changeFailureRate.evidence).toBe("incomplete");
    expect(a.changeFailureRate.failedDeployments).toBe(1);
  });
});

describe("recovery time", () => {
  const f1 = dep({ fail: "2026-03-06T10:00:00" });
  const f2 = dep({ fail: "2026-03-07T10:00:00" });
  const f3 = dep({ error: "2026-03-08T10:00:00" });
  const f4 = dep({ fail: "2026-03-09T10:00:00" });
  const inc = (id: number, open: string, res: string | null): IncidentInput => ({ id, title: `i${id}`, severity: null, status: res ? "resolved" : "open", openedAt: T(open), resolvedAt: res ? T(res) : null });
  const link = (incidentId: number, deploymentId: number): IncidentLinkInput => ({ incidentId, deploymentId, evidence: "explicit_link", qualifying: true });
  it("uses opened to resolved, censors unresolved incidents and counts failures without incident as no recovery evidence", () => {
    const a = analyzeDora(input({
      deployments: [f1, f2, f3, f4],
      incidents: [inc(1, "2026-03-06T10:00:00", "2026-03-06T12:00:00"), inc(2, "2026-03-07T10:00:00", "2026-03-07T20:00:00"), inc(3, "2026-03-08T10:00:00", null)],
      links: [link(1, f1.id), link(2, f2.id), link(3, f3.id)],
    }));
    const r = val<import("./engine").RecoveryValue>(a.recovery);
    expect(r).toMatchObject({ completed: 2, medianHours: 6, p90Hours: 10, unresolved: 1 });
    expect(a.recovery.censored).toHaveLength(1);
    expect(a.recovery.censored[0].openHoursSoFar).toBe((ASOF.getTime() - T("2026-03-08T10:00:00").getTime()) / 3_600_000);
    expect(a.recovery.noRecoveryEvidence).toBe(1); // f4: failed deployment only, never inferred from a later success
    expect(r?.oldestOpenHours).toBe(a.recovery.censored[0].openHoursSoFar);
    expect(a.recovery.notes.join(" ")).toContain("1 unresolved, oldest open for");
    expect(a.rows.failures.find((f) => f.deploymentId === f3.id)?.recovery).toBe("unresolved");
    expect(a.rows.failures.find((f) => f.deploymentId === f4.id)?.recovery).toBe("no_evidence");
  });
  it("counts one observation per incident even when several deployments link to it", () => {
    const a = analyzeDora(input({ deployments: [f1, f2], incidents: [inc(1, "2026-03-06T10:00:00", "2026-03-06T14:00:00")], links: [link(1, f1.id), link(1, f2.id)] }));
    expect(val<import("./engine").RecoveryValue>(a.recovery)?.completed).toBe(1);
  });
  it("is Unknown when every incident is unresolved (never zero)", () => {
    const a = analyzeDora(input({ deployments: [f1], incidents: [inc(1, "2026-03-06T10:00:00", null)], links: [link(1, f1.id)] }));
    expect(a.recovery.value.status).toBe("unknown");
    expect(a.recovery.censored).toHaveLength(1);
  });
});

describe("rework and determinism", () => {
  it("rework is unavailable with its definition and required evidence, and every metric has a definition", () => {
    const a = analyzeDora(input());
    expect(a.rework.status).toBe("unavailable");
    expect(a.rework.definition.length).toBeGreaterThan(20);
    expect(a.rework.requiredEvidence).toContain("revert");
    for (const d of Object.values(DEFINITIONS)) expect(d.formula && d.evidence && d.limitation).toBeTruthy();
    expect(Object.keys(DEFINITIONS)).toHaveLength(5);
  });
  it("no benchmark labels appear in definitions", () => {
    expect(JSON.stringify(DEFINITIONS)).not.toMatch(/elite|high performer|low performer|medium performer/i);
  });
  it("gives the same result for the same input regardless of input order", () => {
    const deployments = [dep({ success: "2026-03-06T10:00:00", commits: [{ sha: "a", evidence: "direct_sha" }] }), dep({ fail: "2026-03-07T10:00:00" }), dep({ success: "2026-03-08T10:00:00", service: "x" })];
    const commits = [commit("a", "2026-03-05T00:00:00"), commit("b", "2026-03-05T01:00:00")];
    const one = analyzeDora(input({ deployments, commits }));
    const two = analyzeDora(input({ deployments: [...deployments].reverse(), commits: [...commits].reverse() }));
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
    expect(JSON.stringify(analyzeDora(input({ deployments, commits })))).toBe(JSON.stringify(one));
  });
});
