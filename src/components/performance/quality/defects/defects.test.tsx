import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeDefects, type ClassificationInput, type DefectInput, type EngineInput } from "@/lib/quality/defects/engine";
import { emptyMappings } from "@/lib/quality/mappings";
import type { DefectRow } from "@/lib/quality/defects/drilldown";
import DefectsView, { Body } from "./DefectsView";
import { ClassifyDialog, DefectTable, PatternTable, QEvidence, ReleaseTable, StageBuckets } from "./Panels";
import { defaultDefectFilters, fmtDays, queryOf } from "./shared";

const d = (day: number) => new Date(Date.UTC(2026, 2, day));
const CATS = { open: "new", done: "done" };
let n = 0;
const def = (o: Partial<DefectInput> = {}): DefectInput => ({
  key: `D-${++n}`, summary: "s", projectKey: "D", squad: "Alpha", assigneeName: "Ann", createdAt: d(5), resolutionDate: null, statusName: "Open", severity: null, parentKey: null, service: null, labels: [],
  history: "none", statusEvents: [], resolutionEvents: [], foundByKeys: [], incidentLink: false, classification: null, releaseIds: [], ...o,
});
const cls = (o: Partial<ClassificationInput> = {}): ClassificationInput => ({ id: 1, stage: "pre_release", productionImpact: "none", releaseVersionId: null, basis: "found before the release", decidedAt: d(9), ...o });
const input = (defects: DefectInput[], o: Partial<EngineInput> = {}): EngineInput => ({
  defects, releases: [], categories: CATS, mappings: { ...emptyMappings(), defect_type: ["Bug"] }, range: { from: d(1), to: d(31) }, asOf: d(31), ...o,
});
const payload = (s = summarizeDefects(input([def(), def({ classification: cls() })])), caps = { evidence: true, classify: true }) => ({ summary: s, options: { projects: ["D"], squads: ["Alpha"], releases: [{ id: 1, name: "R1", projectKey: "D" }] }, restricted: false, capabilities: caps });
const filters = defaultDefectFilters(new Date("2026-03-30T00:00:00Z"));
const body = (p = payload()) => renderToStaticMarkup(<Body d={p} filters={filters} nonce={0} onChanged={() => {}} />);

describe("helpers", () => {
  it("builds queries and formats durations", () => {
    expect(queryOf({ from: "2026-03-01", to: "2026-03-02", project: "D", squad: "A B", release: "4" }, { page: 2 })).toBe("from=2026-03-01&to=2026-03-02&project=D&squad=A+B&release=4&page=2");
    expect(fmtDays(5)).toBe("5.0 h");
    expect(fmtDays(72)).toBe("3.0 d");
    expect(fmtDays(null)).toBe("-");
  });
});

describe("unavailable and unknown states", () => {
  it("spells out Unavailable with the mapping reason and never shows zero defects", () => {
    const html = body(payload(summarizeDefects(input([def()], { mappings: emptyMappings() }))));
    expect(html).toContain("Defect metrics are unavailable");
    expect(html).toContain("No issue type is mapped as a defect");
    expect(html).toContain("Nothing here means zero defects");
  });
  it("shows Unknown with reasons for critical aging, reopen and resolution time", () => {
    const html = body();
    expect(html).toContain('data-kind="unknown"');
    expect(html).toContain("No severity is mapped as critical");
    expect(html).toContain("not been backfilled");
    expect(html).toContain("No eligible defect was resolved in this period.");
  });
  it("states the incomplete-history limitation for a partial history", () => {
    const html = body(payload(summarizeDefects(input([def({ history: "complete", statusName: "Done", statusEvents: [{ at: d(4), from: "Open", to: "Done" }] }), def({ history: "partial", statusName: "Done", resolutionDate: d(9) })], { categories: { open: "new", done: "done" } }))));
    expect(html).toContain("Incomplete history");
    expect(html).toContain("history unavailable");
    expect(html).toContain('data-evidence="incomplete"');
  });
});

describe("accessible and bounded layout", () => {
  it("text alternatives and tables, no horizontal page overflow, no ranking language", () => {
    const html = body();
    expect(html).toContain("<details"); // chart values table
    expect(html).toContain('aria-label="Defects by severity: Unspecified 2"');
    expect(html).toContain('aria-label="Defects by stage:');
    expect(html).not.toMatch(/leaderboard|top (testers|engineers)|ranked by|best (tester|engineer)|worst/i);
    expect(renderToStaticMarkup(<DefectsView />)).toMatch(/Nothing here ranks people/);
  });
  it("tables scroll inside relative overflow-x-auto wrappers", () => {
    const rows: DefectRow[] = [{ key: "D-1", summary: "a very long summary ".repeat(10), projectKey: "D", squad: null, assignee: "Ann", severity: "Unspecified", status: "Open", statusCategory: "new", createdAt: d(5).toISOString(), resolvedAt: null, ageDays: 3, stage: "unclassified", productionImpact: null, releaseVersionId: null, basis: null, reopenCount: null, reopenNote: "History unavailable: reopens cannot be determined for this defect.", foundBy: [], suggestion: "Suggested production impact (inferred): linked to an incident", evidence: "inferred" }];
    const html = renderToStaticMarkup(<DefectTable rows={rows} caption="c" canClassify onClassify={() => {}} />);
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain("break-words");
    expect(html).toContain("Suggested production impact (inferred)");
    expect(html).toContain("Unknown"); // reopen count is Unknown, not 0
    expect(html).toContain("Classify");
    expect(renderToStaticMarkup(<DefectTable rows={rows} caption="c" canClassify={false} onClassify={() => {}} />)).not.toContain(">Classify<");
    expect(renderToStaticMarkup(<PatternTable patterns={[{ kind: "epic", value: "EP-1", count: 3, exampleKeys: ["D-1"] }]} min={3} canDrill={false} onDrill={() => {}} />)).toContain("relative overflow-x-auto");
  });
});

describe("escape analysis and release comparison", () => {
  it("shows the five stage buckets side by side that sum to the total, with known accepted never an escape", () => {
    const s = summarizeDefects(input([def({ classification: cls({ stage: "known_accepted" }) }), def({ classification: cls({ stage: "post_release", productionImpact: "unknown" }) }), def()]));
    const html = renderToStaticMarkup(<StageBuckets s={s.stages} />);
    for (const st of ["pre_release", "known_accepted", "post_release", "production_escape", "unclassified"]) expect(html).toContain(`data-stage="${st}"`);
    expect(html).toContain("add up to 3 defects");
    expect(html).toContain("Never counted as an escape");
    expect(html).toContain("Not assumed to be pre-release");
  });
  it("shows suggestions as inferred candidates that are not counted", () => {
    const s = summarizeDefects(input([def({ incidentLink: true })], { mappings: { ...emptyMappings(), defect_type: ["Bug"], link_incident: ["Incident"] } }));
    const html = body(payload(s));
    expect(html).toContain("not counted as escapes");
    expect(html).toContain('data-evidence="inferred"');
    expect(html).toContain("List suggestions");
  });
  it("release comparison prints the limitation and flags incomparable rows; density is per release", () => {
    const a = (r: number, extra: Partial<DefectInput> = {}) => def({ releaseIds: [r], ...extra });
    const s = summarizeDefects(input([a(1), a(1), a(1), a(1), a(1), a(2)], { releases: [1, 2].map((id) => ({ id, name: `R${id}`, projectKey: "D", released: true, releaseDate: d(10), deliveredRequirements: id === 1 ? 5 : null, requirementReason: "No issue type is mapped as a requirement." })) }));
    const html = renderToStaticMarkup(<ReleaseTable rows={s.releases.rows} comparable={s.releases.comparable} limitation={s.releases.limitation} />);
    expect(html).toContain("Not comparable");
    expect(html).toContain("more than 2x");
    expect(html).toContain('data-comparable="false"');
    expect(html).toContain("per release");
    expect(html).toContain("No issue type is mapped as a requirement.");
    expect(html).toContain("Only 0 of 5 associated defects are classified");
    expect(renderToStaticMarkup(<ReleaseTable rows={[]} comparable={false} limitation="No release has an associated defect." />)).toContain("No release has an associated defect in this selection.");
  });
  it("QEvidence knows reported (a person's classification)", () => {
    expect(renderToStaticMarkup(<QEvidence evidence="reported" />)).toContain("Reported");
    expect(renderToStaticMarkup(<QEvidence evidence="incomplete" />)).toContain("Incomplete");
  });
});

describe("classification dialog and evidence access", () => {
  it("requires a basis and explains the stage rules; Save is disabled until the form is valid", () => {
    const html = renderToStaticMarkup(<ClassifyDialog target={{ key: "D-1", summary: "Boom", stage: "unclassified" }} releases={[{ id: 1, name: "R1" }]} onClose={() => {}} onDone={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("Basis (required, 10-500 characters)");
    expect(html).toContain("<textarea");
    expect(html).toContain("disabled");
    expect(html).toContain("supersedes the current one");
    expect(html).toContain("Confirmed production escape");
    expect(html).toContain("R1");
  });
  it("without evidence access the drilldown (and the assignee) is not offered", () => {
    const html = body(payload(undefined, { evidence: false, classify: false }));
    expect(html).toContain("Individual defects are available to viewers with evidence access.");
    expect(html).not.toContain("Ann");
  });
  it("the page renders filters, every definition with its denominator and exclusions, and a loading state", () => {
    const html = renderToStaticMarkup(<DefectsView />);
    expect(html).toContain("Defect &amp; Escape Intelligence");
    for (const label of ["Project", "Squad", "Release"]) expect(html).toContain(label);
    expect(html).toContain("Reopen rate");
    expect(html).toContain("Denominator: ");
    expect(html).toContain("Exclusions: ");
    expect(html).toContain("Limitation: ");
    expect(html).toContain('role="status"');
  });
});
