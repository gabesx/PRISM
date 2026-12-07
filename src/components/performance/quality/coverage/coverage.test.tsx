import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { analyse, type CoverageInput, type RefInput, type ReqInput, type SnapshotInput } from "@/lib/quality/testcoverage/engine";
import { AutomationPanel, Body, BucketChart, DefinitionsPanel, Effectiveness, GroupTable, QBadge, RequirementTable, SnapshotPanel, TrendPanel, Warnings, type Summary } from "./CoverageView";
import { emptyFilters, queryOf, validPeriod } from "./shared";

const req = (key: string, o: Partial<ReqInput> = {}): ReqInput => ({ key, summary: key, projectKey: "P", issueType: "Story", status: "To Do", assigneeId: 1, assigneeName: "A", squad: "Alpha", deleted: false, delivery: "not_done", fixVersions: [], ...o });
const ref = (s: string, src: string, kind: RefInput["kind"], state: RefInput["state"]): RefInput => ({ subjectKey: s, sourceKey: src, kind, state, executedAt: null, linkType: "Test", visible: true });
const cov = { status: "complete" as const, lastSuccessAt: new Date("2026-11-06T06:00:00Z") };
const input = (o: Partial<CoverageInput> = {}): CoverageInput => ({ asOf: new Date("2026-11-06T12:00:00Z"), requirementGap: null, defectLinkGap: null, release: null, requirements: [], refs: [], links: cov, executions: cov, snapshots: { restricted: false, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: true, trend: { restricted: false, points: [] }, ...o });
const snap = (o: Partial<SnapshotInput> = {}): SnapshotInput => ({ id: 1, testType: "", takenAt: "2026-11-01", planned: 10, executed: 8, passed: 6, failed: 2, blocked: 1, skipped: 1, evidence: "reported", source: "t", ...o });
const body = (i: CoverageInput, caps = { evidence: false, snapshot: false }) => ({ summary: analyse(i).summary, options: { projects: [], squads: [], releases: [] }, restricted: false, release: null, capabilities: caps }) as Summary;
const html = (d: Summary) => renderToStaticMarkup(<Body d={d} filters={emptyFilters()} nonce={0} onSaved={() => {}} />);
const reqs = [req("P-1"), req("P-2"), req("P-3")];
const refs = [ref("P-1", "E-1", "test_execution", "executed"), ref("P-2", "T-2", "test_case", "unknown")];

describe("helpers", () => {
  it("builds queries and validates the optional period", () => {
    expect(queryOf({ ...emptyFilters(), project: "P", release: "7" }, { page: 2 })).toBe("project=P&release=7&page=2");
    expect(queryOf({ ...emptyFilters(), from: "2026-01-01", to: "2026-02-01", basis: "resolved" })).toBe("from=2026-01-01&to=2026-02-01&basis=resolved");
    expect(validPeriod(emptyFilters())).toBeNull();
    expect(validPeriod({ from: "2026-01-01", to: "" })).toMatch(/both/);
    expect(validPeriod({ from: "2026-02-01", to: "2026-01-01" })).toMatch(/end date/);
    expect(validPeriod({ from: "2025-01-01", to: "2026-03-01" })).toMatch(/366/);
  });
});

describe("accessible pieces", () => {
  it("bucket chart has a text alternative and a values table that adds up", () => {
    const h = renderToStaticMarkup(<BucketChart buckets={{ noEvidence: 1, plannedOnly: 1, executed: 2 }} eligible={4} />);
    expect(h).toContain('role="img"');
    expect(h).toContain("Executed 2, Not shown as executed 1, No evidence 1, of 4");
    expect(h).toContain("Values behind the chart");
    expect(h).toContain("Eligible requirements");
  });
  it("evidence badge names the class", () => {
    expect(renderToStaticMarkup(<QBadge evidence="reported" />)).toContain("Reported");
  });
  it("group table suppresses small groups and never ranks", () => {
    const a = analyse(input({ requirements: [req("P-1", { squad: "Zed" }), req("P-2", { squad: "Zed" }), req("P-3", { squad: "Zed" }), req("P-4", { squad: "Tiny" })], refs, canSeeIndividuals: false }));
    const h = renderToStaticMarkup(<GroupTable title="x" rows={a.summary.bySquad} firstColumn="Squad" />);
    expect(h).toContain('data-suppressed="true"');
    expect(h).toContain("fewer than 3");
    expect(h.indexOf("Tiny")).toBeLessThan(h.indexOf("Zed"));
  });
  it("requirement table shows Unknown for an unknown bucket", () => {
    const a = analyse(input({ requirements: reqs, links: { status: "none", lastSuccessAt: null } }));
    expect(renderToStaticMarkup(<RequirementTable rows={a.rows} caption="c" />)).toContain("Unknown");
    expect(renderToStaticMarkup(<RequirementTable rows={[]} caption="c" />)).toContain("No requirements");
  });
  it("warnings render as status messages", () => {
    const h = renderToStaticMarkup(<Warnings warnings={[{ code: "hidden_evidence", severity: "info", message: "Part of this evidence is outside your visibility." }]} />);
    expect(h).toContain("Part of this evidence is outside your visibility.");
    expect(h).toContain('role="status"');
    expect(renderToStaticMarkup(<Warnings warnings={[]} />)).toBe("");
  });
  it("the definitions panel renders every definition", () => {
    const h = renderToStaticMarkup(<DefinitionsPanel />);
    for (const t of ["Requirement design coverage", "Requirement execution coverage", "Regression pass rate", "Automation coverage", "Change coverage", "Numerator", "Exclusions"]) expect(h).toContain(t);
  });
});

describe("the screen", () => {
  it("renders cards, buckets, the automation Unavailable panel and the effectiveness list", () => {
    const h = html(body(input({ requirements: reqs, refs })));
    expect(h).toContain("Design coverage");
    expect(h).toContain("33%");
    expect(h).toContain('data-testid="automation"');
    expect(h).toContain("Unavailable");
    expect(h).toContain('data-testid="effectiveness"');
    expect(h).toContain("Found at other stages");
    expect(h).toContain("see Defect Intelligence");
    expect(h).toContain("relative overflow-x-auto");
  });
  it("shows Unknown rather than 0% or 100% when evidence is not materialised", () => {
    const h = html(body(input({ requirements: reqs, links: { status: "none", lastSuccessAt: null }, executions: { status: "none", lastSuccessAt: null } })));
    expect(h).toContain('data-kind="unknown"');
    expect(h).not.toContain(">0%<");
    expect(h).not.toContain("100%");
    expect(h).toContain("not shown as untested");
    expect(h).toContain("has not been materialised");
  });
  it("no mapping is an Unavailable panel with the reason", () => {
    const h = html(body(input({ requirementGap: "No issue type is mapped as a requirement." })));
    expect(h).toContain("Requirement coverage is unavailable");
    expect(h).toContain("No issue type is mapped as a requirement.");
    expect(h).toContain('data-testid="automation"');
  });
  it("empty scope says so", () => {
    expect(html(body(input()))).toContain("no eligible requirements");
  });
  it("snapshot panel states executed vs planned, separates blocked/skipped, marks an unknown breakdown", () => {
    const rel = { id: 1, name: "R" };
    const full = analyse(input({ release: rel, snapshots: { restricted: false, reportLinked: true, rows: [snap(), snap({ id: 2, testType: "regression" })] } })).summary;
    const h = renderToStaticMarkup(<SnapshotPanel s={full} />);
    expect(h).toContain("Executed 8 of 10 planned tests");
    expect(h).toContain("Blocked");
    expect(h).toContain("Regression pass rate");
    const noSplit = analyse(input({ release: rel, snapshots: { restricted: false, reportLinked: true, rows: [snap({ passed: null, failed: null, blocked: null, skipped: null })] } })).summary;
    expect(renderToStaticMarkup(<SnapshotPanel s={noSplit} />)).toContain("breakdown is Unknown");
    expect(renderToStaticMarkup(<SnapshotPanel s={noSplit} />)).toContain("Unavailable");
    const restricted = analyse(input({ release: rel, snapshots: { restricted: true, reportLinked: false, rows: [] } })).summary;
    const rh = renderToStaticMarkup(<SnapshotPanel s={restricted} />);
    expect(rh).toContain("unrestricted visibility");
    expect(rh).not.toContain("Passed");
  });
  it("the trend panel is restricted for restricted viewers and offers saving only with the capability", () => {
    const f = { ...emptyFilters(), project: "P" };
    const r = renderToStaticMarkup(<TrendPanel trend={{ state: "restricted", points: [] }} snapshot={false} filters={f} onSaved={() => {}} />);
    expect(r).toContain("unrestricted visibility");
    expect(r).not.toContain("Save a snapshot");
    const ok = renderToStaticMarkup(<TrendPanel trend={{ state: "ok", points: [{ metric: "requirement_design_coverage", takenAt: "2026-11-01T00:00:00Z", value: 0.5, numerator: 1, denominator: 2, evidence: "observed" }] }} snapshot filters={f} onSaved={() => {}} />);
    expect(ok).toContain("Save a snapshot of the current figures");
    expect(ok).toContain("Design coverage");
    expect(renderToStaticMarkup(<TrendPanel trend={{ state: "ok", points: [] }} snapshot filters={emptyFilters()} onSaved={() => {}} />)).toContain("Choose a project, squad or release");
  });
  it("evidence-gated lists appear only with the evidence capability", () => {
    const d = body(input({ requirements: reqs, refs }), { evidence: false, snapshot: false });
    expect(html(d)).toContain("need the evidence permission");
    expect(html(body(input({ requirements: reqs, refs }), { evidence: true, snapshot: false }))).toContain("Untested scope");
  });
  it("automation panel names what would enable it", () => {
    const h = renderToStaticMarkup(<AutomationPanel a={analyse(input()).summary.automation} />);
    expect(h).toContain("What would enable it");
    expect(h).toContain("verified automated test evidence");
  });
  it("effectiveness shows Unknown for unmapped links, not zero", () => {
    const e = analyse(input({ requirements: reqs, refs, defectLinkGap: "No link type is mapped." })).summary.effectiveness;
    const h = renderToStaticMarkup(<Effectiveness e={e} />);
    expect(h).toContain("Unknown");
    expect(h).toContain("No link type is mapped.");
  });
});
