import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CoverageSection from "./CoverageSection";
import { IngestForm, RunsTable } from "./IngestionSection";
import MappingsSection, { KindEditor } from "./MappingsSection";
import MatrixSection from "./MatrixSection";
import ClassificationSection from "./ClassificationSection";
import { ingestPayload, runActions, staleText, suggestionsFor, validateIngestForm, validateName, type CoverageRow, type MappingKind, type Seen } from "./shared";

const seen: Seen = {
  issueTypes: [{ name: "Test Execution", count: 12 }, { name: "Story", count: 40 }],
  linkTypes: [{ name: "Test", outward: "tests", count: 9 }], severities: [{ name: "Critical", count: 3 }], labels: [{ name: "prod-impact", count: 2 }], truncated: false,
};
const write = async () => ({ ok: true as const, data: {} });
const empty = Object.fromEntries(["requirement_type", "test_type", "test_execution_type", "defect_type", "release_tracker_type", "link_tests", "link_defect_found", "link_incident", "severity_critical", "label_production_impact", "label_known_accepted"].map((k) => [k, []])) as never;

describe("pure helpers", () => {
  it("suggests seen names that are not mapped yet, case-insensitively, with the outward label as a hint", () => {
    expect(suggestionsFor("test_execution_type", seen, ["test execution"]).map((s) => s.name)).toEqual(["Story"]);
    expect(suggestionsFor("link_tests", seen, [])).toEqual([{ name: "Test", count: 9, hint: "tests" }]);
    expect(suggestionsFor("label_production_impact", seen, [])).toHaveLength(1);
  });
  it("validates a mapping name and the ingestion form", () => {
    expect(validateName("  ")).not.toBeNull();
    expect(validateName("a".repeat(121))).not.toBeNull();
    expect(validateName("<b>")).not.toBeNull();
    expect(validateName("Test Execution")).toBeNull();
    expect(validateIngestForm({ dataset: "evidence_refs", rowBudget: "20000" })).toEqual([]);
    for (const b of ["0", "200001", "1.5", "", "abc"]) expect(validateIngestForm({ dataset: "evidence_refs", rowBudget: b })).toHaveLength(1);
    expect(ingestPayload({ dataset: "execution_snapshots", rowBudget: "50" }, "dry_run")).toEqual({ dataset: "execution_snapshots", mode: "dry_run", rowBudget: 50 });
  });
  it("offers run actions by state and states staleness", () => {
    expect(runActions("running")).toEqual(["pause", "stop"]);
    expect(runActions("paused")).toEqual(["resume", "stop"]);
    expect(runActions("completed")).toEqual([]);
    expect(staleText(null)).toBe("Never succeeded");
    expect(staleText(72)).toBe("3 days ago");
  });
});

describe("rendering", () => {
  it("matrix says per-test results are unavailable (contract only) and scrolls inside its own container", () => {
    const html = renderToStaticMarkup(<MatrixSection capabilities={[
      { dataset: "jira_links", label: "Jira links", status: "live", note: "Live: from Jira" },
      { dataset: "test_reports", label: "Test reports", status: "no_data", note: "none" },
      { dataset: "test_results", label: "Per-test results", status: "unavailable", note: "Unavailable (contract only)." },
    ]} />);
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain("Unavailable (contract only)");
    expect(html).toContain("Live, no data yet");
    expect(html).not.toMatch(/Per-test results<\/th><td[^>]*><span[^>]*>Live</);
  });
  it("mapping editor shows chips with accessible remove buttons and seen-name suggestions", () => {
    const html = renderToStaticMarkup(<KindEditor kind="test_execution_type" label="Test execution issue types" help="h" values={["Test Execution"]} seen={seen} canConfigure write={write} />);
    expect(html).toContain("Test Execution");
    expect(html).toContain('aria-label="Remove Test Execution from Test execution issue types"');
    expect(html).toContain('aria-label="Add Story to Test execution issue types"');
    expect(html).not.toContain('aria-label="Add Test Execution to');
    expect(html).toContain("Add a name");
  });
  it("an unmapped kind says its metrics are Unavailable; read-only viewers get no editing controls", () => {
    const ro = renderToStaticMarkup(<KindEditor kind="defect_type" label="Defect issue types" help="h" values={[]} seen={seen} canConfigure={false} write={write} />);
    expect(ro).toContain("Unavailable");
    expect(ro).not.toContain("Add a name");
    expect(ro).not.toContain("Remove");
  });
  it("mappings section lists the gap reasons, explains re-running, and notes restricted viewers get no suggestions", () => {
    const html = renderToStaticMarkup(<MappingsSection mappings={empty} seen={{ issueTypes: [], linkTypes: [], severities: [], labels: [], truncated: false }} seenRestricted canConfigure={false} gaps={{ tests: "No test execution type and link type are mapped, so test evidence cannot be recognised.", defects: null }} write={write} />);
    expect(html).toContain("test evidence cannot be recognised");
    expect(html).toContain("re-run materialisation");
    expect(html).toContain("full visibility only");
    expect(html).toContain("needs the configure permission");
  });
  it("coverage shows Unknown for never-materialised datasets and an explicit unavailable note", () => {
    const rows: CoverageRow[] = [
      { scopeKey: "global", dataset: "jira_links", status: "none", coveredFrom: null, coveredTo: null, lastSuccessAt: null, lastAttemptAt: null, itemCount: 0, note: null, staleHours: null },
      { scopeKey: "global", dataset: "test_results", status: "unavailable", coveredFrom: null, coveredTo: null, lastSuccessAt: null, lastAttemptAt: null, itemCount: 0, note: "No source supplies per-test pass/fail results.", staleHours: null },
      { scopeKey: "project:QZ", dataset: "defects", status: "complete", coveredFrom: null, coveredTo: null, lastSuccessAt: "2026-11-05T00:00:00Z", lastAttemptAt: null, itemCount: 5, note: null, staleHours: 30 },
    ];
    const html = renderToStaticMarkup(<CoverageSection rows={rows} />);
    expect(html).toContain("Unknown (never materialised)");
    expect(html).toContain("No source supplies per-test pass/fail results.");
    expect(html).toContain("Project QZ");
    expect(html).toContain("30 hours ago");
    expect(html).toContain("relative overflow-x-auto");
  });
  it("ingestion form is disabled with an explanation when the switch is off", () => {
    const off = renderToStaticMarkup(<IngestForm enabled={false} canIngest onSubmit={write} />);
    expect(off).toContain("switched off");
    expect(off).toMatch(/<fieldset[^>]*disabled=""/);
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>Dry run/);
    const on = renderToStaticMarkup(<IngestForm enabled canIngest onSubmit={write} />);
    expect(on).not.toMatch(/<fieldset[^>]*disabled=""/);
    expect(on).toContain("Row budget");
    expect(on).toContain("calls nothing outside");
  });
  it("runs table offers pause/stop for running, resume for paused, and shows the unavailable reason", () => {
    const base = { mode: "execute", pauseReason: null, rowBudget: 100, lastError: null, startedAt: "2026-11-06T00:00:00Z", heartbeatAt: "2026-11-06T00:00:00Z", finishedAt: null };
    const html = renderToStaticMarkup(<RunsTable canIngest onAction={() => {}} runs={[
      { ...base, id: 7, dataset: "evidence_refs", status: "running", counters: { examined: 5, refsNew: 3 } },
      { ...base, id: 8, dataset: "execution_snapshots", status: "paused", pauseReason: "row_budget", counters: { reports: 2, snapshotsNew: 4 } },
      { ...base, id: 9, dataset: "evidence_refs", status: "failed", counters: { unavailable: "No defect type mapped." } },
    ]} />);
    expect(html).toContain("Pause");
    expect(html).toContain("Resume");
    expect(html).toContain("paused (row_budget)");
    expect(html).toContain("5 examined");
    expect(html).toContain("Unavailable: No defect type mapped.");
    expect(html).toContain("relative overflow-x-auto");
  });
});

describe("organisation settings as the source of truth", () => {
  const org = { defect: ["Defect", "Bug"], test: ["Test Execution", "Test"], container: ["Epic", "Test Plan"] };
  const mappings = { ...(empty as unknown as Record<MappingKind, string[]>), defect_type: ["Defect", "Bug"], requirement_type: ["Story"] };
  const sources = Object.fromEntries(Object.keys(empty).map((k) => [k, "none"])) as never as Record<string, "settings" | "admin" | "none">;
  sources.defect_type = "settings";
  sources.requirement_type = "admin";
  const conflicts = [{ kind: "defect_type" as const, value: "Story", reason: "not_org_defect_type", message: "\"Story\" is not an organisation defect type. Change it in Settings → General." }];
  const gaps = { requirements: null, tests: null, defects: null, escapes: null };

  it("a kind that comes from Settings is read-only: chips without remove buttons, no add form, and it says where to change it", () => {
    const html = renderToStaticMarkup(<KindEditor kind="defect_type" label="Defect issue types" help="h" values={["Defect", "Bug"]} seen={seen} canConfigure write={write} source="settings" />);
    expect(html).toContain("Defined in Settings → General");
    expect(html).toContain("Defect");
    expect(html).not.toContain("Remove");
    expect(html).not.toContain("Add a name");
    expect(html).not.toContain("Seen in Jira");
  });
  it("an admin-owned kind is still editable", () => {
    const html = renderToStaticMarkup(<KindEditor kind="requirement_type" label="Requirement issue types" help="h" values={["Story"]} seen={seen} canConfigure write={write} source="admin" />);
    expect(html).toContain("Add a name");
    expect(html).toContain('aria-label="Remove Story from Requirement issue types"');
    expect(html).not.toContain("Defined in Settings");
  });
  it("the section shows the organisation's type lists and each conflict with its reason and 'NOT applied'", () => {
    const html = renderToStaticMarkup(<MappingsSection mappings={mappings} seen={seen} seenRestricted={false} canConfigure gaps={gaps} write={write} mappingSources={sources} org={org} conflicts={conflicts} />);
    expect(html).toContain("Organisation issue types (Settings → General)");
    expect(html).toContain("Container types (never requirements or test evidence)");
    expect(html).toContain("Epic, Test Plan");
    expect(html).toContain('role="alert"');
    expect(html).toContain("1 saved mapping conflicts with the organisation settings and is NOT applied to any metric");
    expect(html).toContain("Defect issue types: Story");
  });
  it("no conflicts and no organisation lists means neither panel renders (restricted viewers and old payloads)", () => {
    const html = renderToStaticMarkup(<MappingsSection mappings={empty} seen={seen} seenRestricted canConfigure={false} gaps={gaps} write={write} org={{ defect: [], test: [], container: [] }} conflicts={[]} />);
    expect(html).not.toContain("Organisation issue types");
    expect(html).not.toContain("NOT applied");
    const old = renderToStaticMarkup(<MappingsSection mappings={empty} seen={seen} seenRestricted canConfigure={false} gaps={gaps} write={write} />);
    expect(old).not.toContain("Organisation issue types");
  });
});

describe("shared classification on the Sources page", () => {
  const view = {
    settingsHref: "/settings",
    types: [
      { typeName: "Story", issues: 2533, identity: "work_item", roles: ["delivery_work", "requirement"], warning: null },
      { typeName: "Task", issues: 18675, identity: "work_item", roles: ["delivery_work"], warning: null },
      { typeName: "Sub Test Execution", issues: 206, identity: "test_type", roles: [], warning: "\"Sub Test Execution\" is an organisation test issue type with no test role assigned in Quality Sources." },
      { typeName: "Initiative", issues: 3, identity: "unknown", roles: [], warning: null },
    ],
    requirementDefault: ["Story"],
    projectPolicies: [{ projectKey: "PRJB", include: ["Task"], exclude: [], basis: "project_key" }],
    conflicts: [],
    policyVersion: "abc123def456",
  };
  it("shows identities and roles read-only, the unresolved types, the project override and the way to the authoritative settings", () => {
    const html = renderToStaticMarkup(<ClassificationSection view={view} />);
    expect(html).toContain("Issue classification");
    expect(html).toContain("comes from the organisation settings and is read-only here");
    expect(html).toContain('href="/settings"');
    expect(html).toContain("Edit in Settings → General");
    expect(html).toContain("Default requirement types: <b>Story</b>");
    expect(html).toContain("<b>PRJB</b> also counts Task");
    expect(html).toContain("matched by project key");
    expect(html).toContain("2 types are unresolved: Sub Test Execution (test (role unassigned)), Initiative (unclassified)");
    expect(html).toContain("Unresolved types are not counted as evidence or requirements");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<form");
  });
  it("shows identity conflicts as an alert and says nothing about overrides when there are none", () => {
    const html = renderToStaticMarkup(<ClassificationSection view={{ ...view, projectPolicies: [], conflicts: ["\"Bug\" is listed as defect/bug types and work item types."], types: [] }} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("listed as defect/bug types and work item types");
    expect(html).toContain("No project overrides.");
    expect(html).not.toContain("unresolved");
  });
});

