import { describe, expect, it } from "vitest";
import {
  analyseTcmsRequirements, buildEvidence, buildTcmsSection, failureMessage, isDeprecated, MAX_RUNS_READ, OUTCOMES, readIssueKeys, selectRunsToRead, tcmsProgress, TCMS_DEFINITIONS,
  type LoadResult, type RawCase, type RawRun, type RawRunDetail, type TcmsEvidenceSnapshot,
} from "./tcmsEvidence";

const toListRow = (d: RawRunDetail): RawRun => { const { cases, ...r } = d; void cases; return r; };
const NOW = new Date("2026-11-23T10:00:00Z");
const kase = (id: number, jiraKey: string | null, labels: string | null = null): RawCase => ({ id, jiraKey, labels });
const run = (id: number, status: string, at: string | null, cases: [number, string][] = [], o: Partial<RawRunDetail> = {}): RawRunDetail => ({ id, status, createdAt: at, startedAt: null, completedAt: at, deletedAt: null, cases: cases.map(([testCaseId, s]) => ({ testCaseId, status: s })), ...o });
const build = (cases: RawCase[], runs: RawRunDetail[] | null, o: { unreadable?: number; list?: RawRun[] | null } = {}) =>
  buildEvidence({ cases, runList: o.list === undefined ? (runs === null ? null : runs.map(toListRow)) : o.list, details: runs ?? [], unreadable: o.unreadable ?? 0, now: NOW });
const req = (key: string, o: Partial<{ projectKey: string | null; summary: string | null }> = {}) => ({ key, summary: key, projectKey: key.slice(0, key.lastIndexOf("-")), status: "To Do", squad: "Alpha", assigneeName: "A", ...o });

describe("reading the Jira key field", () => {
  it("reads a key, a browse URL and a list; distinct and in order", () => {
    expect(readIssueKeys("OD-12")).toEqual(["OD-12"]);
    expect(readIssueKeys("https://allofresh.atlassian.net/browse/CSE-3566?xp")).toEqual(["CSE-3566"]);
    expect(readIssueKeys("OD-1, OD-2; AO-3 OD-1")).toEqual(["OD-1", "OD-2", "AO-3"]);
  });
  it("reads nothing from text without an issue key, and never guesses lower-case or partial keys", () => {
    for (const t of ["", "   ", null, undefined, "TBD", "od-12", "12", "OD-", "-12"]) expect(readIssueKeys(t)).toEqual([]);
    expect(readIssueKeys("x".repeat(2001))).toEqual([]);
  });
  it("recognises deprecated labels in a list and nothing else", () => {
    expect(isDeprecated("temp-deprecated")).toBe(true);
    expect(isDeprecated("CSA;temp-deprecated")).toBe(true);
    expect(isDeprecated("voucher;kredivo")).toBe(false);
    expect(isDeprecated(null)).toBe(false);
  });
});

describe("latest result per test case", () => {
  const cases = [kase(1, "OD-1"), kase(2, "OD-2")];
  it("takes the most recent run that gives a result and counts the case once", () => {
    const s = build(cases, [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "failed"]]), run(11, "completed", "2026-10-15T00:00:00Z", [[1, "passed"]]), run(12, "completed", "2026-10-20T00:00:00Z", [[1, "passed"], [2, "failed"]])]);
    expect(s.linked.find((c) => c.id === 1)!.latest).toMatchObject({ status: "passed", runId: 12 });
    expect(s.linked.find((c) => c.id === 2)!.latest).toMatchObject({ status: "failed", runId: 12 });
    expect(s.progress.latest.passed + s.progress.latest.failed).toBe(2);
  });
  it("a later run where the case is untested or in progress does not hide an earlier result", () => {
    const s = build(cases, [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]]), run(11, "completed", "2026-11-01T00:00:00Z", [[1, "untested"], [2, "untested"]]), run(12, "in_progress", "2026-11-05T00:00:00Z", [[1, "in_progress"]])]);
    expect(s.linked.find((c) => c.id === 1)!.latest).toMatchObject({ status: "passed", runId: 10 });
    expect(s.linked.find((c) => c.id === 2)!.latest).toBeNull();
  });
  it("a later failure replaces an earlier pass (the latest attempt is what counts)", () => {
    const s = build(cases, [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]]), run(11, "completed", "2026-10-02T00:00:00Z", [[1, "failed"]])]);
    expect(s.linked[0].latest).toMatchObject({ status: "failed", runId: 11 });
  });
  it("is independent of the order the runs arrive in, and the run id breaks a same-instant tie", () => {
    const a = run(10, "completed", "2026-10-01T00:00:00Z", [[1, "failed"]]);
    const b = run(11, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]]);
    expect(build(cases, [a, b]).linked[0].latest?.status).toBe("passed");
    expect(build(cases, [b, a]).linked[0].latest?.status).toBe("passed");
  });
  it("ignores aborted, pending and deleted runs entirely", () => {
    const s = build(cases, [
      run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]]),
      run(11, "aborted", "2026-10-09T00:00:00Z", [[1, "failed"]]),
      run(12, "pending", "2026-10-10T00:00:00Z", [[1, "failed"]]),
      run(13, "completed", "2026-10-11T00:00:00Z", [[1, "failed"]], { deletedAt: "2026-10-12T00:00:00Z" }),
    ]);
    expect(s.linked[0].latest).toMatchObject({ status: "passed", runId: 10 });
  });
  it("dates a run by completion, then start, then creation", () => {
    const early = run(10, "completed", null, [[1, "passed"]], { completedAt: null, startedAt: null, createdAt: "2026-10-01T00:00:00Z" });
    const late = run(11, "completed", null, [[1, "failed"]], { completedAt: null, startedAt: "2026-10-05T00:00:00Z", createdAt: "2026-09-01T00:00:00Z" });
    expect(build(cases, [early, late]).linked[0].latest?.status).toBe("failed");
  });
  it("keeps a status it does not know as Other: never executed, never lost", () => {
    const s = build(cases, [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "needs_review"]])]);
    expect(s.linked[0].latest?.status).toBe("other");
    expect(s.progress.latest.other).toBe(1);
  });
  it("counts results for cases TCMS no longer lists separately, never in the active totals", () => {
    const s = build(cases, [run(10, "completed", "2026-10-01T00:00:00Z", [[99, "passed"]])]);
    expect(s.progress.unlistedResults).toBe(1);
    expect(s.progress.latest.passed).toBe(0);
  });
});

describe("building the snapshot", () => {
  it("counts a case with a deprecated label like any other and only flags it: TCMS has no deprecated status", () => {
    const s = build([kase(1, "OD-1"), kase(2, "OD-1", "temp-deprecated"), kase(3, null)], []);
    expect(s.progress).toMatchObject({ cases: 3, labelledDeprecated: 1 });
    expect(s.linked.map((c) => [c.id, c.labelledDeprecated])).toEqual([[1, false], [2, true]]);
  });
  it("a labelled-deprecated case that has been run keeps its result", () => {
    const s = build([kase(1, "OD-1", "temp-deprecated")], [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]])]);
    expect(s.linked[0].latest?.status).toBe("passed");
    expect(s.progress.latest.passed).toBe(1);
  });
  it("lists a case that appears twice once", () => {
    expect(build([kase(1, "OD-1"), kase(1, "OD-1")], []).progress.cases).toBe(1);
  });
  it("names the projects TCMS speaks for, from every readable key, and counts text it cannot read", () => {
    const s = build([kase(1, "OD-1, AO-4"), kase(2, "CSE-9"), kase(3, "see wiki"), kase(4, "   ")], []);
    expect(s.projects).toEqual(["AO", "CSE", "OD"]);
    expect(s.unreadableLinks).toBe(1);
    expect(s.partial.join(" ")).toMatch(/no readable issue key/);
  });
  it("says so when the run list could not be read: execution is unknown, not zero", () => {
    const s = build([kase(1, "OD-1")], null);
    expect(s.runs).toBeNull();
    expect(s.partial.join(" ")).toMatch(/list of test runs could not be read/);
    expect(tcmsProgress(s, true).state).toBe("unknown");
  });
  it("flags run details that could not be read, and runs beyond the cap", () => {
    const list: RawRun[] = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, status: "completed" }));
    const some = buildEvidence({ cases: [], runList: list, details: [run(1, "completed", "2026-10-01T00:00:00Z"), run(2, "completed", "2026-10-02T00:00:00Z")], unreadable: 1, now: NOW });
    expect(some.partial.join(" ")).toMatch(/1 of 5 test runs with results could not be read/);
    expect(some.partial.join(" ")).toMatch(/only the newest 300/); // 5 - 2 read - 1 unreadable = 2 never read
  });
  it("does not count pending or aborted runs as unread", () => {
    const list: RawRun[] = [{ id: 1, status: "completed" }, { id: 2, status: "pending" }, { id: 3, status: "aborted" }];
    const s = buildEvidence({ cases: [], runList: list, details: [run(1, "completed", "2026-10-01T00:00:00Z")], unreadable: 0, now: NOW });
    expect(s.partial).toEqual([]);
    expect(s.runs).toMatchObject({ total: 3, read: 1, notUsable: 2 });
  });
  it("reads the newest runs with results first, never more than the cap, and skips runs that cannot hold results", () => {
    const list: RawRun[] = [
      ...Array.from({ length: MAX_RUNS_READ + 20 }, (_, i) => ({ id: i + 1, status: "completed", completedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString() })),
      { id: 900, status: "pending", completedAt: "2030-01-01T00:00:00Z" }, { id: 901, status: "aborted" }, { id: 902, status: "completed", deletedAt: "2026-01-01T00:00:00Z" },
    ];
    const picked = selectRunsToRead(list);
    expect(picked).toHaveLength(MAX_RUNS_READ);
    expect(picked[0].id).toBe(MAX_RUNS_READ + 20);
    expect(picked.some((r) => r.id >= 900)).toBe(false);
  });
  it("is deterministic", () => {
    const cases = [kase(2, "OD-2"), kase(1, "OD-1")];
    const runs = [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"], [2, "failed"]])];
    expect(JSON.stringify(build(cases, runs))).toBe(JSON.stringify(build([...cases].reverse(), runs)));
  });
});

describe("requirements matched to TCMS", () => {
  const snap = (cases: RawCase[], runs: RawRunDetail[]): TcmsEvidenceSnapshot => build(cases, runs);
  const cases = [kase(1, "OD-1"), kase(2, "OD-2"), kase(3, "OD-2"), kase(4, "OD-3"), kase(5, "OD-4"), kase(6, "OD-5", "temp-deprecated"), kase(7, "OD-6"), kase(8, "OD-6"), kase(9, "OD-7"), kase(10, "AO-1")];
  const runs = [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"], [2, "passed"], [3, "untested"], [4, "failed"], [5, "blocked"], [7, "passed"], [8, "passed"]])];
  const reqs = [req("OD-1"), req("OD-2"), req("OD-3"), req("OD-4"), req("OD-5"), req("OD-6"), req("OD-7"), req("OD-8"), req("DA-1"), req("DA-2")];
  const a = analyseTcmsRequirements(reqs, snap(cases, runs));

  it("only measures requirements in projects TCMS names, and says how many it left out instead of calling them untested", () => {
    expect(a.summary).toMatchObject({ state: "ok", inReach: 8, outOfReach: 2, tcmsProjects: ["OD"] }); // AO is a TCMS project but none of these requirements is in it
    expect(a.rows.map((r) => r.key)).toEqual(["OD-1", "OD-2", "OD-3", "OD-4", "OD-5", "OD-6", "OD-7", "OD-8"]);
  });
  it("classifies each requirement by the latest results of ALL its active linked cases", () => {
    const o = Object.fromEntries(a.rows.map((r) => [r.key, r.outcome]));
    expect(o).toEqual({ "OD-1": "passed", "OD-2": "partly_passed", "OD-3": "failed", "OD-4": "not_executed", "OD-5": "not_executed", "OD-6": "passed", "OD-7": "not_executed", "OD-8": "no_case" });
  });
  it("partitions the denominator: the five outcomes add up to the requirements in reach", () => {
    const sum = OUTCOMES.reduce((s, k) => s + a.summary.outcomes![k], 0);
    expect(sum).toBe(a.summary.inReach);
    expect(a.summary.outcomes).toEqual({ no_case: 1, not_executed: 3, partly_passed: 1, failed: 1, passed: 2 });
  });
  it("design and execution coverage use the same denominator and execution needs a passed or failed result", () => {
    expect(a.summary.withCase).toBe(7); // OD-1..7
    expect(a.summary.design).toEqual({ status: "ok", value: 7 / 8 });
    expect(a.summary.executed).toBe(4); // OD-1, OD-2, OD-3, OD-6 (OD-4 is only blocked; OD-7 never ran)
    expect(a.summary.execution).toEqual({ status: "ok", value: 4 / 8 });
  });
  it("a requirement named only by a deprecated-labelled case is covered by it, and flagged", () => {
    expect(a.rows.find((r) => r.key === "OD-5")).toMatchObject({ cases: 1, labelledDeprecated: 1, outcome: "not_executed" });
    expect(a.summary.withDeprecatedLabel).toBe(1);
  });
  it("does not count two cases, or two runs, as two requirements or two results", () => {
    const o = a.rows.find((r) => r.key === "OD-6")!;
    expect(o).toMatchObject({ cases: 2, passed: 2 });
    expect(a.summary.withCase).toBe(7);
  });
  it("a case naming several requirements covers each of them once, and an Epic key covers nothing beneath it", () => {
    const s = snap([kase(1, "OD-1 OD-2 OD-1"), kase(2, "OD-100")], [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]])]);
    const r = analyseTcmsRequirements([req("OD-1"), req("OD-2"), req("OD-5")], s); // OD-100 (an Epic, say) is not any of these
    expect(r.rows.map((x) => [x.key, x.cases])).toEqual([["OD-1", 1], ["OD-2", 1], ["OD-5", 0]]);
  });
  it("is Unknown, never 0%, when nothing can be matched", () => {
    const none = analyseTcmsRequirements(reqs, snap([kase(1, null)], []));
    expect(none.summary).toMatchObject({ state: "unknown", withCase: null });
    expect(none.summary.design.status).toBe("unknown");
    expect(none.summary.execution.status).toBe("unknown");
    const outside = analyseTcmsRequirements([req("DA-1")], snap(cases, runs));
    expect(outside.summary.state).toBe("unknown");
    expect(outside.summary.reason).toMatch(/no test case for the project of the 1 eligible requirement/);
    expect(JSON.stringify(outside.summary)).not.toMatch(/\bOD\b|\bAO\b/); // TCMS's project list is not disclosed to a view that cannot see those projects
    expect(outside.summary.tcmsProjects).toEqual([]);
    const empty = analyseTcmsRequirements([], snap(cases, runs));
    expect(empty.summary.state).toBe("unknown");
  });
  it("is incomplete, not observed, when the snapshot is partial", () => {
    const part = analyseTcmsRequirements(reqs, build(cases, runs, { unreadable: 1, list: [...runs.map(toListRow), { id: 11, status: "completed" }] }));
    expect(part.summary.evidence).toBe("incomplete");
    expect(a.summary.evidence).toBe("observed");
  });
  it("matches by exact key across projects: the same number in another project is another issue", () => {
    const r = analyseTcmsRequirements([req("OD-1"), req("AO-1")], snap([kase(1, "OD-1")], [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "failed"]])]));
    expect(r.rows.find((x) => x.key === "AO-1")).toBeUndefined(); // AO is not a project TCMS names here
    expect(r.rows.find((x) => x.key === "OD-1")!.outcome).toBe("failed");
  });
  it("is independent of input order", () => {
    const b = analyseTcmsRequirements([...reqs].reverse(), snap([...cases].reverse(), [...runs].reverse()));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
});

describe("execution progress", () => {
  const s = build([kase(1, "OD-1"), kase(2, null), kase(3, null), kase(4, null, "temp-deprecated")], [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"], [2, "failed"], [4, "passed"]]), run(11, "completed", "2026-10-02T00:00:00Z", [[1, "passed"]])]);
  it("rates every listed case once, counting the deprecated-labelled one that was run", () => {
    const p = tcmsProgress(s, true);
    expect(p).toMatchObject({ state: "ok", cases: 4, labelledDeprecated: 1, withResult: 3, executed: 3, notRun: 1 });
    expect(p.resultRate).toEqual({ status: "ok", value: 3 / 4 });
    expect(p.passRate).toEqual({ status: "ok", value: 2 / 3 });
    expect(p.runs).toMatchObject({ total: 2, read: 2 });
  });
  it("is restricted for a viewer without unrestricted visibility and carries no figures", () => {
    const p = tcmsProgress(s, false);
    expect(p.state).toBe("restricted");
    expect(p.cases).toBeNull();
    expect(p.latest).toBeNull();
    expect(JSON.stringify(p)).not.toMatch(/"cases":\d/);
  });
  it("has an Unknown pass rate when nothing executed", () => {
    expect(tcmsProgress(build([kase(1, null)], []), true).passRate.status).toBe("unknown");
  });
});

describe("the section for the page", () => {
  const snapshot = build([kase(1, "OD-1")], [run(10, "completed", "2026-10-01T00:00:00Z", [[1, "passed"]])]);
  const fresh = { fetchedAt: NOW.toISOString(), ageSeconds: 30, source: "cache" as const, stale: false, cacheStore: "memory" as const, failure: null };
  const input = (load: LoadResult, o: Partial<Parameters<typeof buildTcmsSection>[0]> = {}) => buildTcmsSection({ rows: [req("OD-1")], load, reportsVisible: true, canRefresh: true, requirementsReason: null, ...o });
  it("ok: carries freshness, requirements and progress", () => {
    const s = input({ ok: true, snapshot, freshness: fresh });
    expect(s.availability).toMatchObject({ state: "ok", reason: null, canRefresh: true });
    expect(s.availability.freshness?.ageSeconds).toBe(30);
    expect(s.requirements?.state).toBe("ok");
    expect(s.progress?.state).toBe("ok");
  });
  it("stale: serves the last copy and says why and how old", () => {
    const s = input({ ok: true, snapshot, freshness: { ...fresh, source: "last_good", stale: true, ageSeconds: 4000, failure: "unavailable" } });
    expect(s.availability.state).toBe("stale");
    expect(s.availability.reason).toMatch(/cannot be reached/);
    expect(s.requirements?.state).toBe("ok");
  });
  it("unavailable and warming carry no numbers at all", () => {
    for (const reason of ["unavailable", "timeout", "disabled", "misconfigured", "unauthorized", "forbidden", "not_found", "rate_limited", "bad_response", "warming"] as const) {
      const s = input({ ok: false, reason });
      expect(s.requirements).toBeNull();
      expect(s.progress).toBeNull();
      expect(s.availability.state).toBe(reason === "warming" ? "warming" : "unavailable");
      expect(s.availability.reason).toBe(failureMessage(reason));
    }
  });
  it("failure messages never carry a URL, status line or token", () => {
    for (const reason of ["unavailable", "timeout", "disabled", "misconfigured", "unauthorized", "forbidden", "not_found", "rate_limited", "bad_response", "error", "warming"] as const) expect(failureMessage(reason)).not.toMatch(/https?:|tcms_|Bearer|\b[45]\d\d\b/);
  });
  it("reports the Jira-side reason when requirements cannot be stated, but keeps TCMS freshness", () => {
    const s = input({ ok: true, snapshot, freshness: fresh }, { requirementsReason: "No issue type is mapped as a requirement." });
    expect(s.requirements).toMatchObject({ state: "unknown", reason: "No issue type is mapped as a requirement." });
    expect(s.availability.freshness).not.toBeNull();
  });
  it("defines every TCMS figure, including what it leaves out", () => {
    for (const d of Object.values(TCMS_DEFINITIONS)) for (const v of Object.values(d)) expect(v.length).toBeGreaterThan(10);
  });
});

describe("review fixes", () => {
  const cases = [kase(1, "OD-1"), kase(2, "OD-2")];
  it("reads keys only as whole tokens: no key from a longer identifier, a CVE, a chained id or a lower-case word", () => {
    for (const t of ["PRE-OD-12", "CVE-2024-1234", "OD-12-34", "ABOD-12x", "OD-12_x", "xOD-12", "ABCDEFGHIJK-12", "A-12", "OD-12345678"]) expect(readIssueKeys(t), t).toEqual([]);
    for (const [t, keys] of [["(OD-12)", ["OD-12"]], ["OD-1,OD-2", ["OD-1", "OD-2"]], ["see https://x.atlassian.net/browse/CSE-3566?focusedId=1", ["CSE-3566"]], ["OD-12.", ["OD-12"]], ["OD-12\nAO-3", ["OD-12", "AO-3"]], ["[GROWPAY-1857]", ["GROWPAY-1857"]]] as [string, string[]][]) expect(readIssueKeys(t), t).toEqual(keys);
  });
  it("counts a paused run's results, dated by its last update", () => {
    const paused = run(11, "paused", null, [[1, "failed"]], { completedAt: null, startedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-10-20T00:00:00Z", createdAt: "2026-09-01T00:00:00Z" });
    const finished = run(10, "completed", "2026-10-10T00:00:00Z", [[1, "passed"]]);
    // started before the completed run, but its results were entered after it: dated by the last update, it is the later one
    expect(build(cases, [finished, paused]).linked[0].latest).toMatchObject({ status: "failed", runId: 11 });
    expect(selectRunsToRead([{ id: 1, status: "paused" }, { id: 2, status: "pending" }]).map((r) => r.id)).toEqual([1]);
  });
  it("when no run result could be read at all, execution is Unknown, never 0 executed", () => {
    const list: RawRun[] = [{ id: 1, status: "completed" }, { id: 2, status: "completed" }];
    const s = buildEvidence({ cases, runList: list, details: [], unreadable: 2, now: NOW });
    expect(s.runs).toBeNull();
    expect(s.partial.join(" ")).toMatch(/None of the 2 test runs with results could be read/);
    const a = analyseTcmsRequirements([req("OD-1"), req("OD-2")], s);
    expect(a.summary.design).toEqual({ status: "ok", value: 1 });
    expect(a.summary.execution.status).toBe("unknown");
    expect(a.summary).toMatchObject({ executed: null, outcomes: null, executionKnown: false });
    expect(a.rows.every((r) => r.executionKnown === false)).toBe(true);
    expect(tcmsProgress(s, true).state).toBe("unknown");
  });
  it("no pending/aborted-only run list is mistaken for a failure: nothing to read is not an outage", () => {
    const s = buildEvidence({ cases, runList: [{ id: 1, status: "pending" }, { id: 2, status: "aborted" }], details: [], unreadable: 0, now: NOW });
    expect(s.runs).toMatchObject({ total: 2, read: 0, notUsable: 2 });
    expect(s.partial).toEqual([]);
  });
  it("says so when TCMS reports more runs than could be listed (a page failed, or the page cap)", () => {
    const s = buildEvidence({ cases, runList: [{ id: 1, status: "completed" }], details: [run(1, "completed", "2026-10-01T00:00:00Z")], unreadable: 0, runsTotal: 166, now: NOW });
    expect(s.partial.join(" ")).toMatch(/TCMS reports 166 test runs but only 1 could be listed/);
    expect(s.runs?.total).toBe(166);
    expect(analyseTcmsRequirements([req("OD-1")], s).summary.evidence).toBe("incomplete");
  });
  it("does not tell a viewer without unrestricted visibility how big TCMS is: partial reasons carry no counts", () => {
    const partial = buildEvidence({ cases: [...cases, kase(3, "see wiki")], runList: [{ id: 1, status: "completed" }, { id: 2, status: "completed" }], details: [run(1, "completed", "2026-10-01T00:00:00Z")], unreadable: 1, runsTotal: 166, now: NOW });
    const fresh = { fetchedAt: NOW.toISOString(), ageSeconds: 1, source: "live" as const, stale: false, cacheStore: "memory" as const, failure: null };
    const input = { rows: [req("OD-1")], load: { ok: true as const, snapshot: partial, freshness: fresh }, canRefresh: false, requirementsReason: null };
    const restricted = buildTcmsSection({ ...input, reportsVisible: false });
    expect(restricted.availability.partial).toHaveLength(1);
    expect(JSON.stringify(restricted)).not.toMatch(/166|\b[0-9]+ of [0-9]+ test runs|no readable issue key/);
    expect(buildTcmsSection({ ...input, reportsVisible: true }).availability.partial.join(" ")).toMatch(/166/);
    const none = buildEvidence({ cases, runList: [], details: [], unreadable: 0, now: NOW });
    expect(buildTcmsSection({ ...input, load: { ok: true, snapshot: none, freshness: fresh }, reportsVisible: false }).availability.partial).toEqual([]);
  });
  it("never names TCMS projects when requirement coverage itself is unavailable", () => {
    const fresh = { fetchedAt: NOW.toISOString(), ageSeconds: 1, source: "live" as const, stale: false, cacheStore: "memory" as const, failure: null };
    const s = buildTcmsSection({ rows: [], load: { ok: true, snapshot: build(cases, []), freshness: fresh }, reportsVisible: false, canRefresh: false, requirementsReason: "No issue type is mapped as a requirement." });
    expect(s.requirements?.tcmsProjects).toEqual([]);
    expect(JSON.stringify(s)).not.toMatch(/\bOD\b/);
  });
});
