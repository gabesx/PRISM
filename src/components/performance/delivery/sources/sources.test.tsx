import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CoverageSection from "./CoverageSection";
import EnvironmentsSection from "./EnvironmentsSection";
import { IngestForm, RunsTable } from "./IngestionSection";
import { IncidentList } from "./IncidentsSection";
import MatrixSection from "./MatrixSection";
import { MappingDialog } from "./RepositoriesSection";
import RepositoriesSection from "./RepositoriesSection";
import { classifyName, ingestPayload, mappingPayload, runActions, staleText, validateEnvName, validateIngestForm, validateMappingForm, type RepoRow } from "./shared";

const TODAY = "2026-11-06";
const repo: RepoRow = { id: 1, fullName: "org/api", provider: "github", archived: false, squad: null, current: null, upcoming: null, coverage: [] };
const write = async () => ({ ok: true as const, data: {} });

describe("pure helpers", () => {
  it("builds and validates the mapping payload", () => {
    expect(mappingPayload({ repositoryId: 1, squad: "A", effectiveFrom: "2026-11-01" })).toEqual({ repositoryId: 1, squad: "A", effectiveFrom: "2026-11-01" });
    expect(validateMappingForm({ repositoryId: 1, squad: "", effectiveFrom: "bad" }, ["A"])).toHaveLength(2);
    expect(validateMappingForm({ repositoryId: 1, squad: "Nope", effectiveFrom: "2026-11-01" }, ["A"])).toEqual(["Choose a squad from the list."]);
  });
  it("classifies a name only when asked, and moves it between lists", () => {
    const c = classifyName({ production: [], nonProduction: [] }, " Prod ", "production");
    expect(c).toEqual({ production: ["prod"], nonProduction: [] });
    expect(classifyName(c, "prod", "nonProduction")).toEqual({ production: [], nonProduction: ["prod"] });
    expect(classifyName(c, "prod", "unknown")).toEqual({ production: [], nonProduction: [] });
    expect(validateEnvName(c, "  ")).not.toBeNull();
  });
  it("validates the ingestion form", () => {
    const ok = { dataset: "deployments" as const, repositoryId: 1, from: "2026-10-01", to: "2026-11-01", mode: "dry_run" as const, requestBudget: "200" };
    expect(validateIngestForm(ok, TODAY)).toEqual([]);
    expect(ingestPayload(ok)).toMatchObject({ requestBudget: 200, mode: "dry_run" });
    expect(validateIngestForm({ ...ok, requestBudget: "5001" }, TODAY).length).toBe(1);
    expect(validateIngestForm({ ...ok, requestBudget: "1.5" }, TODAY).length).toBe(1);
    expect(validateIngestForm({ ...ok, dataset: "incidents" }, TODAY).length).toBe(1);
    expect(validateIngestForm({ ...ok, from: "2024-01-01" }, TODAY).length).toBe(1);
    expect(validateIngestForm({ ...ok, to: "2026-12-01" }, TODAY).length).toBe(1);
    expect(validateIngestForm({ ...ok, repositoryId: null }, TODAY).length).toBe(1);
  });
  it("offers run actions by state", () => {
    expect(runActions("running")).toEqual(["pause", "stop"]);
    expect(runActions("paused")).toEqual(["resume", "stop"]);
    expect(runActions("completed")).toEqual([]);
    expect(staleText(null)).toBe("Never succeeded");
  });
});

describe("rendering", () => {
  it("matrix shows live vs contract only and wraps in a scroll container", () => {
    const html = renderToStaticMarkup(<MatrixSection matrix={[{ provider: "github", label: "GitHub", cells: [{ dataset: "commits", status: "live", note: "n" }, { dataset: "incidents", status: "unavailable", note: "n" }] }]} />);
    expect(html).toContain("Live");
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain("Unavailable");
  });
  it("repositories: unmapped is Unknown, with actions only for configurers", () => {
    const props = { repos: [repo], total: 1, page: 1, pageSize: 25, unmapped: 1, visible: 1, squads: ["A"], today: TODAY, write, search: "", onSearch: () => {}, onPage: () => {} };
    const admin = renderToStaticMarkup(<RepositoriesSection {...props} canConfigure />);
    expect(admin).toContain("Unknown (unmapped)");
    expect(admin).toContain("Set squad");
    expect(admin).toContain("relative overflow-x-auto");
    const ro = renderToStaticMarkup(<RepositoriesSection {...props} canConfigure={false} />);
    expect(ro).not.toContain("Set squad");
    expect(ro).toContain("Read only");
  });
  it("mapping dialog is labelled, modal and starts with a visible validation reason", () => {
    const html = renderToStaticMarkup(<MappingDialog repo={repo} squads={["A", "B"]} today={TODAY} write={write} onClose={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Choose a squad.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save mapping/);
  });
  it("coverage shows Unknown for never-fetched datasets", () => {
    const html = renderToStaticMarkup(<CoverageSection repos={[repo]} sourceCoverage={[]} />);
    expect(html).toContain("Unknown (never fetched)");
  });
  it("environments: seen names start Unknown and the editor needs the capability", () => {
    const seen = [{ name: "prod-eu", deployments: 4, classification: "unknown" as const }];
    const html = renderToStaticMarkup(<EnvironmentsSection saved={{ production: [], nonProduction: [] }} seen={seen} truncated={false} canConfigure onSaved={() => {}} />);
    expect(html).toContain("prod-eu");
    expect(html).toContain("Unknown (excluded)");
    expect(html).toContain("Save environments");
    expect(renderToStaticMarkup(<EnvironmentsSection saved={{ production: ["prod"], nonProduction: [] }} seen={seen} truncated={false} canConfigure={false} onSaved={() => {}} />)).not.toContain("Save environments");
  });
  it("ingestion form is disabled with an explanation when the switch is off", () => {
    const off = renderToStaticMarkup(<IngestForm repos={[{ id: 1, fullName: "org/api" }]} enabled={false} canIngest today={TODAY} onDone={() => {}} />);
    expect(off).toContain("switched off");
    expect(off).toMatch(/<fieldset[^>]*disabled=""/);
    expect(off).toContain("fetches from GitHub");
    const on = renderToStaticMarkup(<IngestForm repos={[{ id: 1, fullName: "org/api" }]} enabled canIngest today={TODAY} onDone={() => {}} />);
    expect(on).not.toMatch(/<fieldset[^>]*disabled=""/);
    expect(on).toContain("Request budget");
  });
  it("runs table offers pause/stop for running runs", () => {
    const html = renderToStaticMarkup(<RunsTable runs={[{ id: 7, dataset: "commits", repositoryId: 1, mode: "execute", status: "running", windowFrom: "2026-10-01T00:00:00Z", windowTo: "2026-11-01T00:00:00Z", requestBudget: 100, startedAt: "2026-11-06T00:00:00Z" }]} canIngest onAction={() => {}} repoNames={new Map([[1, "org/api"]])} />);
    expect(html).toContain("Pause");
    expect(html).toContain("Stop");
    expect(html).not.toContain("Resume");
  });
  it("incident list explains when no source is connected, and labels candidates as not evidence", () => {
    expect(renderToStaticMarkup(<IncidentList incidents={[]} connected={false} canConfigure onLink={() => {}} onUnlink={() => {}} busyKey={null} />)).toContain("No incident source is connected");
    const html = renderToStaticMarkup(<IncidentList connected canConfigure busyKey={null} onLink={() => {}} onUnlink={() => {}} incidents={[{ id: 1, source: "x", externalId: "1", title: "Outage", severity: "sev1", status: "open", openedAt: "2026-11-05T10:00:00Z", resolvedAt: null, repositoryId: 1, repository: "org/api", links: [], candidates: [{ deploymentId: 9, repositoryId: 1, environment: "production", createdAt: "2026-11-05T09:00:00Z", sha: "abcdef123", label: "time_window_candidate", qualifying: false }], candidateNote: "Proximity in time is not evidence" }]} />);
    expect(html).toContain("time_window_candidate");
    expect(html).toContain("Confirm as cause");
    expect(html).toContain("Not counted as caused by a deployment");
  });
});
