import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { analyse, type CoverageInput, type ReqInput } from "@/lib/quality/testcoverage/engine";
import { buildEvidence, buildTcmsSection, type LoadResult, type TcmsSection as SectionData } from "@/lib/quality/testcoverage/tcmsEvidence";
import { Body, DefinitionsPanel, TcmsRequirementTable, type Summary } from "./CoverageView";
import TcmsSection, { ageText, Freshness, OutcomeChart, ProgressPanel, RequirementsPanel, TcmsBody } from "./TcmsSection";
import { emptyFilters } from "./shared";

const noop = () => {};
const req = (key: string): ReqInput => ({ key, summary: key, projectKey: key.split("-")[0], issueType: "Story", status: "To Do", assigneeId: 1, assigneeName: "A", squad: "Alpha", deleted: false, delivery: "not_done", fixVersions: [] });
const snapshot = buildEvidence({
  cases: [{ id: 1, jiraKey: "OD-1", labels: null }, { id: 2, jiraKey: "OD-2", labels: null }, { id: 3, jiraKey: "OD-3", labels: null }, { id: 4, jiraKey: null, labels: null }],
  runList: [{ id: 10, status: "completed" }],
  details: [{ id: 10, status: "completed", completedAt: "2026-11-01T00:00:00Z", cases: [{ testCaseId: 1, status: "passed" }, { testCaseId: 2, status: "failed" }] }],
  unreadable: 0, now: new Date("2026-11-23T10:00:00Z"),
});
const fresh = { fetchedAt: "2026-11-23T10:00:00.000Z", ageSeconds: 600, source: "cache" as const, stale: false, cacheStore: "memory" as const, failure: null };
const section = (load: LoadResult, o: { reportsVisible?: boolean; canRefresh?: boolean } = {}): SectionData => buildTcmsSection({ rows: ["OD-1", "OD-2", "OD-3", "OD-4"].map(req), load, reportsVisible: o.reportsVisible ?? true, canRefresh: o.canRefresh ?? true, requirementsReason: null });
const html = (s: SectionData) => renderToStaticMarkup(<TcmsBody s={s} onRefresh={noop} />);

describe("TCMS section states", () => {
  it("ok: shows source, freshness, cache store, the denominator and the buckets that add up", () => {
    const h = html(section({ ok: true, snapshot, freshness: fresh }));
    expect(h).toContain("Source: TCMS test cases and test runs.");
    expect(h).toContain("10 minutes ago");
    expect(h).toContain("this server&#x27;s memory");
    expect(h).toContain("Requirements TCMS can speak for");
    expect(h).toContain("eligible requirements you can see in OD");
    expect(h).toContain("3 of 4 named by a TCMS test case");
    expect(h).toContain("2 of 4 have a linked test whose latest result is passed or failed");
    expect(h).toContain("Requirements in TCMS-covered projects");
    expect(h).toContain("progress of the TCMS suite itself");
    expect(h).toContain("Requirement coverage: has a TCMS test case");
    expect(h).toContain("Execution evidence: a linked test ran");
    expect(h).toContain("TCMS suite execution progress (not requirement coverage)");
    expect(h).toContain("Read from TCMS test cases and test runs");
    expect(h).not.toContain("Read directly from Jira");
    expect(h).toContain("Refresh from TCMS");
  });
  it("names the Redis cache when that is the store", () => {
    expect(html(section({ ok: true, snapshot, freshness: { ...fresh, cacheStore: "redis" } }))).toContain("shared Redis");
  });
  it("hides the refresh button from a viewer who may not refresh", () => {
    expect(html(section({ ok: true, snapshot, freshness: fresh }, { canRefresh: false }))).not.toContain("Refresh from TCMS");
  });
  it("stale: warns with the reason, says Jira is unaffected, and still shows the last figures", () => {
    const h = html(section({ ok: true, snapshot, freshness: { ...fresh, source: "last_good", stale: true, ageSeconds: 7200, failure: "unavailable" } }));
    expect(h).toContain('data-warning="tcms_stale"');
    expect(h).toContain("cannot be reached");
    expect(h).toContain("2 hours ago");
    expect(h).toContain("Jira figures are not affected");
    expect(h).toContain("last copy kept by this server");
  });
  it("partial: lists every reason the data is incomplete and marks the figures Incomplete", () => {
    const partial = buildEvidence({ cases: [{ id: 1, jiraKey: "OD-1", labels: null }, { id: 2, jiraKey: "see wiki", labels: null }], runList: [{ id: 1, status: "completed" }, { id: 2, status: "completed" }], details: [{ id: 1, status: "completed", completedAt: "2026-11-01T00:00:00Z", cases: [{ testCaseId: 1, status: "passed" }] }], unreadable: 1, now: new Date("2026-11-23T10:00:00Z") });
    const h = html(section({ ok: true, snapshot: partial, freshness: fresh }));
    expect((h.match(/data-warning="tcms_partial"/g) ?? []).length).toBe(2);
    expect(h).toContain("1 of 2 test runs with results could not be read");
    expect(h).toContain("no readable issue key");
    expect(h).toContain('data-evidence="incomplete"');
  });
  it("restricted: the viewer sees their requirement figures and a sentence instead of the TCMS-wide ones", () => {
    const h = html(section({ ok: true, snapshot, freshness: fresh }, { reportsVisible: false }));
    expect(h).toContain("unrestricted visibility only");
    expect(h).toContain('data-testid="tcms-requirements"');
    expect(h).not.toMatch(/active test cases have a result/);
  });
  it("unavailable: says so, offers a retry, claims nothing is zero, and shows no figures", () => {
    for (const reason of ["unavailable", "timeout", "disabled", "unauthorized"] as const) {
      const h = html(section({ ok: false, reason }));
      expect(h).toContain("TCMS figures are unavailable");
      expect(h).toContain("Nothing here means zero");
      expect(h).toContain("Jira-based figures above are not affected");
      expect(h).not.toContain("Requirements TCMS can speak for");
      expect(h).not.toMatch(/0%/);
    }
  });
  it("warming: tells the viewer it is being fetched and offers to check again", () => {
    const h = html(section({ ok: false, reason: "warming" }));
    expect(h).toContain("Loading TCMS data");
    expect(h).toContain("Check again");
  });
  it("unknown requirement coverage reads Unknown with the reason, never 0%", () => {
    const s = buildTcmsSection({ rows: [req("DA-1")], load: { ok: true, snapshot, freshness: fresh }, reportsVisible: true, canRefresh: false, requirementsReason: null });
    const h = renderToStaticMarkup(<RequirementsPanel r={s.requirements!} />);
    expect(h).toContain("Unknown");
    expect(h).toContain("This is not 0%");
    expect(h).not.toMatch(/(?<!not )\d+%/); // no percentage is shown at all
  });
  it("tells a person what was left out and what was flagged: other projects, and cases with a deprecated label (counted, not excluded)", () => {
    const withDeprecated = buildEvidence({ cases: [{ id: 1, jiraKey: "OD-1", labels: null }, { id: 2, jiraKey: "OD-2", labels: "temp-deprecated" }], runList: [], details: [], unreadable: 0, now: new Date() });
    const s = buildTcmsSection({ rows: [req("OD-1"), req("OD-2"), req("DA-1"), req("DA-2")], load: { ok: true, snapshot: withDeprecated, freshness: fresh }, reportsVisible: true, canRefresh: false, requirementsReason: null });
    const h = renderToStaticMarkup(<RequirementsPanel r={s.requirements!} />);
    expect(h).toContain("2 eligible requirements in other projects are not measured here");
    expect(h).toContain("not counted as untested");
    expect(h).toContain("1 requirement is linked by a test case with a deprecated label");
    expect(h).toContain("such cases are run, so it is counted");
  });
});

describe("when no run result could be read", () => {
  const none = buildEvidence({ cases: [{ id: 1, jiraKey: "OD-1", labels: null }], runList: [{ id: 1, status: "completed" }], details: [], unreadable: 1, now: new Date("2026-11-23T10:00:00Z") });
  it("shows requirement coverage but says execution evidence is Unknown: no 0%, no 'not executed' bar", () => {
    const s = buildTcmsSection({ rows: [req("OD-1"), req("OD-2")], load: { ok: true, snapshot: none, freshness: fresh }, reportsVisible: true, canRefresh: true, requirementsReason: null });
    const h = renderToStaticMarkup(<RequirementsPanel r={s.requirements!} />);
    expect(h).toContain("Execution evidence is Unknown");
    expect(h).toContain("no test run result could be read");
    expect(h).not.toContain('data-outcome=');
    expect(h).toContain("50%"); // requirement coverage (1 of 2) is still stated
    expect(h).not.toMatch(/Execution evidence: a linked test ran<\/h3><\/div><div class="mt-2[^>]*>0%/);
    const full = html(section({ ok: true, snapshot: none, freshness: fresh }));
    expect(full).toContain('data-warning="tcms_partial"');
    expect(full).toContain("None of the 1 test run with results could be read");
  });
  it("the list labels an unreadable outcome Unknown instead of Not executed", () => {
    const row = { key: "OD-1", summary: "s", projectKey: "OD", status: "To Do", squad: "A", assigneeName: null, cases: 1, labelledDeprecated: 0, passed: 0, failed: 0, otherResult: 0, noResult: 1, executionKnown: false, outcome: "not_executed" as const };
    const h = renderToStaticMarkup(<TcmsRequirementTable rows={[row, { ...row, key: "OD-2", cases: 0, outcome: "no_case" }]} />);
    expect(h).toContain("Unknown (no run result readable)");
    expect(h).not.toContain(">Not executed<");
    expect(h).toContain("No TCMS test case");
  });
});

describe("pieces", () => {
  it("the outcome chart has a text alternative and a values table that adds up", () => {
    const h = renderToStaticMarkup(<OutcomeChart outcomes={{ no_case: 1, not_executed: 1, partly_passed: 1, failed: 1, passed: 2 }} total={6} />);
    expect(h).toContain('role="img"');
    expect(h).toContain("All linked tests passed 2");
    expect(h).toContain("Values behind the TCMS chart");
    expect(h).toContain("Requirements in TCMS-covered projects");
  });
  it("the progress panel prints the result table and the window it covers", () => {
    const h = renderToStaticMarkup(<ProgressPanel p={section({ ok: true, snapshot, freshness: fresh }).progress!} />);
    expect(h).toContain("Latest result of each TCMS test case");
    expect(h).toContain("Not run in any recorded run");
    expect(h).toContain("Based on 1 test run");
    expect(h).toContain("each test counted once");
  });
  it("formats ages in plain words", () => {
    expect(ageText(30)).toBe("just now");
    expect(ageText(600)).toBe("10 minutes ago");
    expect(ageText(7200)).toBe("2 hours ago");
    expect(ageText(86400 * 3)).toBe("3 days ago");
  });
  it("freshness shows nothing when there is no copy at all", () => {
    expect(renderToStaticMarkup(<Freshness a={{ state: "ok", reason: null, code: null, freshness: null, partial: [], canRefresh: true }} onRefresh={noop} />)).not.toContain("Updated");
  });
  it("the drilldown table lists cases per requirement and flags deprecated ones", () => {
    const h = renderToStaticMarkup(<TcmsRequirementTable rows={[{ key: "OD-1", summary: "s", projectKey: "OD", status: "To Do", squad: "A", assigneeName: null, cases: 2, labelledDeprecated: 1, passed: 1, failed: 1, otherResult: 0, noResult: 0, executionKnown: true, outcome: "failed" }]} />);
    expect(h).toContain("Has a failed test");
    expect(h).toContain("1 labelled deprecated");
    expect(renderToStaticMarkup(<TcmsRequirementTable rows={[]} />)).toContain("No requirements");
  });
  it("loads on its own: the section renders a loading state while the request is out", () => {
    const h = renderToStaticMarkup(<TcmsSection filters={emptyFilters()} nonce={0} />);
    expect(h).toContain("Test cases and runs in TCMS");
    expect(h).toContain('aria-label="Loading TCMS data"');
  });
});

describe("inside the Coverage page", () => {
  const cov = { status: "complete" as const, lastSuccessAt: new Date("2026-11-06T06:00:00Z") };
  const input = (): CoverageInput => ({ asOf: new Date("2026-11-06T12:00:00Z"), requirementGap: null, defectLinkGap: null, release: null, requirements: [req("P-1")], refs: [], links: cov, executions: cov, snapshots: { restricted: false, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: true, trend: { restricted: false, points: [] } });
  const summary = (): Summary => ({ summary: analyse(input()).summary, options: { projects: [], squads: [], releases: [] }, restricted: false, release: null, capabilities: { evidence: true, snapshot: false } });
  it("adds the TCMS section without changing the Jira-based figures or removing any existing section", () => {
    const h = renderToStaticMarkup(<Body d={summary()} filters={emptyFilters()} nonce={0} onSaved={noop} />);
    for (const t of ["Design coverage", "Execution coverage", "Requirement coverage", "Execution status and regression", "Automation evidence", "Effectiveness indicators", "Coverage by squad", "Coverage by release", "Coverage trend", "Test cases and runs in TCMS"]) expect(h, t).toContain(t);
    expect(h.indexOf("Execution status and regression")).toBeLessThan(h.indexOf("Test cases and runs in TCMS"));
    expect(h.indexOf("Test cases and runs in TCMS")).toBeLessThan(h.indexOf("Automation evidence"));
  });
  it("does not offer TCMS when requirement coverage itself is unavailable (no requirement type mapped)", () => {
    const d = summary();
    d.summary = analyse({ ...input(), requirementGap: "No issue type is mapped as a requirement." }).summary;
    expect(renderToStaticMarkup(<Body d={d} filters={emptyFilters()} nonce={0} onSaved={noop} />)).not.toContain("Test cases and runs in TCMS");
  });
  it("explains the TCMS figures in the definitions", () => {
    const h = renderToStaticMarkup(<DefinitionsPanel />);
    for (const t of ["TCMS requirement design coverage", "TCMS requirement execution coverage", "TCMS execution progress", "a test case on an Epic does not cover"]) expect(h).toContain(t.replace("'", "&#x27;"));
  });
});
