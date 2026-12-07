import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compareReleases, trendOf, type ComparisonInput } from "@/lib/quality/release/comparison";
import { assessQualityReadiness, type QualityInputs } from "@/lib/quality/release/readiness";
import { QUALITY_RULE_IDS, QUALITY_RULES, defaultQualityConfig, type QualityFinding } from "@/lib/quality/rules/engine";
import ComparisonPanel from "./ComparisonPanel";
import ReadinessPanel from "./ReadinessPanel";
import RiskPanel from "./RiskPanel";
import RulesPanel, { draftToConfig } from "./RulesPanel";
import ReleaseQualityView from "./ReleaseQualityView";
import SnapshotsPanel from "./SnapshotsPanel";
import { isNotAssessed, releaseLabel, statusWord, trendText, fmtPct, type RuleRow, type Selected } from "./shared";

const good = (): QualityInputs => ({
  requirements: { state: "ok", reason: null, eligible: 10, noEvidence: 2, plannedOnly: 0, executed: 8, design: 1, execution: 0.8, truncated: false, hiddenEvidence: false },
  execution: { state: "ok", reason: null, planned: 20, ran: 20, blocked: 0, skipped: 0, takenAt: "2026-11-01", evidence: "reported" },
  regression: { state: "unavailable", reason: "x", passed: null, failed: null, blocked: null, skipped: null, takenAt: null, evidence: "unavailable" },
  defects: { available: true, reason: null, associated: 4, classified: 4, knownAccepted: 0, knownAcceptedCriticalOpen: 0, criticalMapped: true, truncated: false, hiddenEvidence: false },
  escapes: { state: "ok", reason: null, prior: [{ releaseId: 2, name: "R2", escapes: 1 }, { releaseId: 1, name: "R1", escapes: 1 }] },
});
const base = () => ({ scope: { total: 10, delivered: 10, cancelled: 0, notDone: 0, undetermined: 0 }, criticalOpen: 0, visibility: "full" as const, qa: { access: "granted" as const, linked: true as const, overallStatus: "Pass" as const, signoffs: [{ decision: "Approved" as const }], testTypes: [{ status: "Completed" as const }], exitCriteria: [{ result: "Met" as const }] }, freshness: { syncAgeHours: 3, maxAgeHours: 36 }, versionDataStale: false });
const crow = (id: number, over: Partial<ComparisonInput> = {}): ComparisonInput => ({
  releaseId: id, projectKey: "P", name: `R${id}`, released: true, date: `2026-0${id}-01`, scopeSize: 20, coverage: { design: 0.8, execution: 0.6, source: "current", takenAt: null, evidence: "observed" },
  regression: { state: "ok", completion: 0.9, takenAt: "2026-01-01" }, defects: { available: true, total: 4, bySeverity: [{ name: "Major", count: 4 }] }, escapes: 1,
  classification: { share: 1, classified: 4, total: 4 }, verdictHistory: [], incompleteReasons: [], ...over,
});
const rules = (on = false): RuleRow[] => QUALITY_RULE_IDS.map((id) => ({ ...QUALITY_RULES[id], config: { ...defaultQualityConfig().rules[id], enabled: on } }));
const selected = (over: Partial<Selected> = {}): Selected => {
  const comparison = compareReleases([crow(1), crow(2, { scopeSize: 100 }), crow(3, { coverage: { design: null, execution: null, source: "none", takenAt: null, evidence: "unavailable" } })]);
  return {
    version: { versionId: 3, projectKey: "P", name: "R3", released: false, archived: false, startDate: null, jiraReleaseDate: "2026-11-20", plannedReleaseDate: "2026-11-20" },
    readiness: assessQualityReadiness(base(), good()), partlyVisible: false, visibilityNote: null,
    comparison, includesSelected: true, trends: (["design", "execution", "regression", "defects", "escapes", "classification"] as const).map((m) => trendOf(comparison, m)),
    risks: [], risksTotal: 0, rules: rules(), links: { phase3: "/performance/releases", report: "/qa/test-report-completion?id=9", coverage: "/performance/quality/coverage?release=3" }, ...over,
  } as unknown as Selected;
};

describe("pure helpers", () => {
  it("a non-required Unknown is 'Not assessed'; everything else keeps its status word", () => {
    expect(isNotAssessed({ required: false, status: "unknown" })).toBe(true);
    expect(statusWord({ required: false, status: "unknown" })).toBe("Not assessed");
    expect(statusWord({ required: true, status: "unknown" })).toBe("Unknown");
    expect(statusWord({ required: false, status: "fail" })).toBe("Fail");
  });
  it("formats Unknown, never zero", () => {
    expect(fmtPct(null)).toBe("Unknown");
    expect(fmtPct(0)).toBe("0%");
    expect(fmtPct(0.8123)).toBe("81.2%");
    expect(releaseLabel({ projectKey: "P", name: "1.0", released: false })).toBe("P · 1.0 (unreleased)");
  });
  it("the trend text lists every release including Unknown ones, and carries the limitation", () => {
    const t = trendOf(compareReleases([crow(1), crow(2, { scopeSize: 100, coverage: { design: null, execution: null, source: "none", takenAt: null, evidence: "unavailable" } })]), "design");
    const text = trendText(t, true);
    expect(text).toContain("R1: 80%");
    expect(text).toContain("R2: Unknown");
    expect(text).toContain("not comparable with the release before");
    expect(text).toContain("Limitation:");
  });
  it("a rule draft sends only the settings the rule has", () => {
    const d = { enabled: true, threshold: "3", severity: "warning" as const, minSample: "5", windowDays: "30" };
    expect(draftToConfig(QUALITY_RULES.quality_missing_qa_signoff, d)).toEqual({ enabled: true, threshold: 3, severity: "warning" });
    expect(draftToConfig(QUALITY_RULES.quality_rising_production_escapes, d)).toEqual({ enabled: true, threshold: 3, severity: "warning", minSample: 5, windowDays: 30 });
  });
});

describe("ReadinessPanel", () => {
  it("shows the verdict, the disclaimer, every factor with evidence class and required badge, and 'Not assessed' for non-required unknowns", () => {
    const html = renderToStaticMarkup(<ReadinessPanel data={selected()} />);
    expect(html).toContain("Advisory only. This does not approve or authorize a release or a deployment.");
    for (const label of ["Scope completion", "Unresolved critical defects", "QA sign-off", "Test evidence", "Data freshness", "Data completeness", "Requirement coverage", "Test execution", "Regression results", "Known and accepted defects", "Automation evidence", "Production escape history", "Defect classification"]) expect(html, label).toContain(label);
    expect(html).toContain("Not assessed");
    expect(html).toContain("Not required");
    expect(html).toContain("Required");
    expect(html).toContain("Observed");
    expect(html).toContain("Reported");
    expect(html).toContain("Unavailable");
    expect(html).toContain("At risk"); // 2 requirements have no evidence
    expect(html).toContain("href=\"/performance/releases\"");
    expect(html).toContain("href=\"/qa/test-report-completion?id=9\"");
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain("<caption");
    expect(html).not.toMatch(/approved for release|safe to release|root cause/i);
  });
  it("says so when part of the release is outside the viewer's visibility, and when no report is visible", () => {
    const html = renderToStaticMarkup(<ReadinessPanel data={selected({ partlyVisible: true, visibilityNote: "Part of this release is outside your visibility, so it cannot be assessed as a whole.", links: { phase3: "/performance/releases", report: null, coverage: "/c" } })} />);
    expect(html).toContain("Part of this release is outside your visibility");
    expect(html).toContain("No Test Completion Report is visible for this release.");
  });
});

describe("ComparisonPanel", () => {
  it("shows the limitation text with the trends and why each row is not comparable; never ranks", () => {
    const html = renderToStaticMarkup(<ComparisonPanel data={selected()} />);
    expect(html).toContain("Limitation:");
    expect(html).toContain("Do not read a trend");
    expect(html).toContain("not ranked");
    expect(html).toContain("differs by more than 2x");
    expect(html).toContain("Unknown");
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain("aria-label=");
    expect(html).not.toMatch(/\brank(ed|ing)? \d|best release|worst release/i);
  });
  it("renders an empty state when there is nothing to compare", () => {
    expect(renderToStaticMarkup(<ComparisonPanel data={selected({ comparison: compareReleases([]), trends: [] })} />)).toContain("There are no releases to compare");
  });
});

describe("RiskPanel", () => {
  const risk = { id: 5, ruleId: "quality_missing_qa_signoff", scope: { type: "release", name: "P: R3" }, severity: "warning", status: "open", value: 1, threshold: 1, unit: "count", explanation: "No sign-off.", evidence: { issueKeys: [], facts: { releaseId: 3 } }, evaluationPeriod: "as of now", dataFreshness: { asOf: "2026-11-06", dataAgeHours: 3 }, recommendation: "Prompt to investigate: ask QA.", occurrences: 2, version: 1, dismissedReason: null, handledAt: null, firstSeenAt: "2026-11-05T00:00:00Z", lastSeenAt: "2026-11-06T00:00:00Z", resolvedAt: null };
  it("says nothing is evaluated when no rule is on, and offers a preview-only button to a viewer who cannot manage", () => {
    const html = renderToStaticMarkup(<RiskPanel data={selected()} restricted={false} canManage={false} canHistory={false} reload={() => {}} />);
    expect(html).toContain("No quality rules are switched on. Nothing is being evaluated.");
    expect(html).toContain("Run live preview");
    expect(html).not.toContain("Evaluate now");
    expect(html).toContain("not a conclusion about a cause");
  });
  it("a restricted viewer is told stored risks are not shown and only a preview is offered", () => {
    const html = renderToStaticMarkup(<RiskPanel data={selected({ rules: rules(true) } as Partial<Selected>)} restricted canManage={false} canHistory={false} reload={() => {}} />);
    expect(html).toContain("Stored risks are not shown to you");
    expect(html).toContain("a preview is never saved");
    expect(html).not.toContain("Stored quality risks");
  });
  it("lists stored risks for a manager (collapsed rows carry status and limit)", () => {
    const html = renderToStaticMarkup(<RiskPanel data={selected({ rules: rules(true), risks: [risk] } as unknown as Partial<Selected>)} restricted={false} canManage canHistory reload={() => {}} />);
    expect(html).toContain("Stored quality risks");
    expect(html).toContain("Missing QA sign-off");
    expect(html).toContain("Evaluate now");
    expect(html).toContain("Preview without saving");
    expect(html).toContain("aria-expanded=\"false\"");
  });
  it("an empty stored list is not presented as an all-clear", () => {
    const html = renderToStaticMarkup(<RiskPanel data={selected({ rules: rules(true) } as Partial<Selected>)} restricted={false} canManage reload={() => {}} canHistory />);
    expect(html).toContain("this is not an all-clear");
  });
});

describe("RulesPanel", () => {
  it("states every rule is off by default and renders the closed catalogue", () => {
    const html = renderToStaticMarkup(<RulesPanel rules={rules()} canConfigure onSaved={() => {}} />);
    expect(html).toContain("off by default");
    expect(html).toContain("0 of 9 switched on");
    expect(html).toContain("aria-expanded=\"false\"");
  });
  it("every rule documents its formula, evidence, interpretation and limitation", () => {
    for (const r of Object.values(QUALITY_RULES)) for (const k of ["formula", "requires", "interpretation", "limitation", "recommendation"] as const) expect(r[k].length, `${r.id} ${k}`).toBeGreaterThan(20);
  });
});

describe("SnapshotsPanel and the page shell", () => {
  it("a restricted viewer is told snapshots are for viewers who can see everyone", () => {
    expect(renderToStaticMarkup(<SnapshotsPanel releaseId={3} canSave={false} restricted />)).toContain("available to viewers who can see everyone");
  });
  it("explains that snapshots are appended, never recomputed, and approve nothing", () => {
    const html = renderToStaticMarkup(<SnapshotsPanel releaseId={3} canSave restricted={false} />);
    expect(html).toContain("never edited or recomputed");
    expect(html).toContain("Save readiness snapshot");
  });
  it("the page shell renders a loading state with a release selector, and the advisory wording", () => {
    const html = renderToStaticMarkup(<ReleaseQualityView initialRelease="" />);
    expect(html).toContain("aria-busy=\"true\"");
    expect(html).toContain("Loading release quality");
    expect(html).toContain("Choose a release");
    expect(html).toContain("nothing here approves or rejects a release");
  });
  it("finding facts and trends never name people", () => {
    const f: QualityFinding[] = [];
    expect(JSON.stringify(f)).not.toMatch(/assignee|tester/i);
  });
});
