import { describe, expect, it } from "vitest";
import { emptyMappings, type QualityMappings } from "../mappings";
import { summarizeDefects } from "../defects/engine";
import { ok, unknown } from "../types";
import { analyse } from "../testcoverage/engine";
import { headlineCards } from "./cards";
import { defectsPart, automationPart, regressionPart, reportsPart, requirementsPart } from "./compose";
import { freshnessRows, STALE_HOURS } from "./freshness";
import { buildSetup, type SetupFacts } from "./setup";
import type { Overview } from "./types";

const full = (): QualityMappings => ({ ...emptyMappings(), requirement_type: ["Story"], test_execution_type: ["Test Execution"], link_tests: ["Test"], defect_type: ["Bug"] });
const facts = (o: Partial<SetupFacts> = {}): SetupFacts => ({ mappings: emptyMappings(), refsExist: false, history: { complete: 0, partial: 0, unavailable: 0 }, reports: { visible: true, withProgress: 0 }, defects: { total: 0, classified: 0 }, ingestionEnabled: false, ...o });
const item = (f: SetupFacts, id: string) => buildSetup(f).find((i) => i.id === id)!;

describe("setup checklist", () => {
  it("on an empty database nothing is done and the results source is never available", () => {
    const items = buildSetup(facts());
    expect(items.map((i) => i.id)).toEqual(["mappings", "evidence", "history", "reports", "classified", "results", "ingestion"]);
    expect(items.filter((i) => i.state === "done")).toEqual([]);
    expect(item(facts(), "results").state).toBe("unavailable");
    expect(item(facts(), "results").detail).toMatch(/^Not available/);
  });
  it("mappings are done only when all four are mapped and name what is missing", () => {
    expect(item(facts({ mappings: full() }), "mappings").state).toBe("done");
    const p = item(facts({ mappings: { ...full(), link_tests: [] } }), "mappings");
    expect(p.state).toBe("partial");
    expect(p.detail).toContain("test link type");
  });
  it("history, classification and reports follow their facts", () => {
    expect(item(facts({ history: { complete: 2, partial: 0, unavailable: 0 } }), "history").state).toBe("done");
    expect(item(facts({ history: { complete: 2, partial: 1, unavailable: 0 } }), "history").state).toBe("partial");
    expect(item(facts({ mappings: full(), defects: { total: 4, classified: 4 } }), "classified").state).toBe("done");
    expect(item(facts({ mappings: full(), defects: { total: 4, classified: 1 } }), "classified").state).toBe("partial");
    expect(item(facts({ mappings: full(), defects: { total: 4, classified: 0 } }), "classified").state).toBe("todo");
    expect(item(facts({ reports: { visible: true, withProgress: 1 } }), "reports").state).toBe("done");
  });
  it("restricted viewers get a restricted reports item with no count and no link", () => {
    const i = item(facts({ reports: { visible: false, withProgress: 9 } }), "reports");
    expect(i.state).toBe("restricted");
    expect(i.href).toBeNull();
    expect(i.detail).not.toMatch(/\d/);
  });
  it("ingestion reflects the switch", () => {
    expect(item(facts({ ingestionEnabled: true }), "ingestion").state).toBe("done");
    expect(item(facts(), "ingestion").state).toBe("todo");
  });
});

const NOW = new Date("2026-11-06T12:00:00Z");
describe("freshness", () => {
  it("never materialised is not complete; stale is flagged; test_results is unavailable; restricted hides reports and counts", () => {
    const map = new Map([["defects" as const, { dataset: "defects" as const, status: "complete" as const, coveredFrom: null, coveredTo: null, lastSuccessAt: new Date(NOW.getTime() - (STALE_HOURS + 2) * 3_600_000), itemCount: 42, note: null }]]);
    const rows = freshnessRows(undefined, map, false, NOW);
    expect(rows).toHaveLength(6);
    const by = Object.fromEntries(rows.map((r) => [r.dataset, r]));
    expect(by.defects.stale).toBe(true);
    expect(by.defects.stalenessText).toMatch(/^Stale/);
    expect(by.jira_links.status).toBe("none");
    expect(by.jira_links.stalenessText).toBe("No successful run recorded.");
    expect(by.test_results.status).toBe("unavailable");
    const r = freshnessRows(undefined, map, true, NOW);
    expect(r.find((x) => x.dataset === "test_reports")!.status).toBe("restricted");
    expect(r.find((x) => x.dataset === "defects")!.itemCount).toBeNull();
  });
  it("a project row wins over the global row", () => {
    const row = (status: "complete" | "partial") => new Map([["jira_links" as const, { dataset: "jira_links" as const, status, coveredFrom: null, coveredTo: null, lastSuccessAt: NOW, itemCount: 1, note: null }]]);
    expect(freshnessRows(row("partial"), row("complete"), false, NOW)[0].status).toBe("partial");
  });
});

const coverage = (restricted = false) => analyse({ asOf: NOW, requirementGap: "No issue type is mapped as a requirement.", defectLinkGap: null, release: null, requirements: [], refs: [], links: { status: "none", lastSuccessAt: null }, executions: { status: "none", lastSuccessAt: null }, snapshots: { restricted, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: false, trend: { restricted, points: [] } }).summary;
const noDefects = () => summarizeDefects({ defects: [], releases: [], categories: {}, mappings: emptyMappings(), range: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") }, asOf: NOW });
const base = (s = coverage(), d = noDefects()) => ({ requirements: { status: "ok" as const, ...requirementsPart(s) }, reports: { status: "ok" as const, ...reportsPart(s) }, regression: { status: "ok" as const, ...regressionPart(s) }, automation: { status: "ok" as const, ...automationPart(s) }, defects: { status: "ok" as const, ...defectsPart(d) } }) satisfies Pick<Overview, "requirements" | "reports" | "regression" | "automation" | "defects">;

describe("headline cards", () => {
  it("with nothing mapped every card is a non-value with a reason and no number", () => {
    const cards = headlineCards(base());
    expect(cards).toHaveLength(11);
    for (const c of cards) {
      expect(c.state, c.id).not.toBe("value");
      expect(c.value, c.id).toBeNull();
      expect(c.reason, c.id).toBeTruthy();
    }
    expect(cards.find((c) => c.id === "automation")!.state).toBe("unavailable");
    expect(cards.find((c) => c.id === "reopen")!.reason).toMatch(/mapped/);
  });
  it("restricted viewers get Restricted report cards", () => {
    const cards = headlineCards(base(coverage(true)));
    expect(cards.find((c) => c.id === "reports")!.state).toBe("restricted");
    expect(cards.find((c) => c.id === "regression")!.state).toBe("restricted");
  });
  it("an error part becomes error cards while the others keep their state", () => {
    const cards = headlineCards({ ...base(), defects: { status: "error", message: "Could not load defect figures." } });
    expect(cards.filter((c) => c.group === "defects").every((c) => c.state === "error" && c.value === null)).toBe(true);
    expect(cards.find((c) => c.id === "design")!.state).toBe("unavailable");
  });
  it("known values map with evidence and a numerator/denominator detail; unknown stays unknown", () => {
    const d = base();
    const withRate: Overview["requirements"] = { status: "ok", ...requirementsPart(coverage()), state: "ok", reason: null, eligible: 4, design: { value: ok(0.5), numerator: 2, denominator: 4, evidence: "observed" }, execution: { value: unknown("Execution evidence is not materialised."), numerator: null, denominator: 4, evidence: "unavailable" } };
    const cards = headlineCards({ ...d, requirements: withRate });
    const design = cards.find((c) => c.id === "design")!;
    expect([design.state, design.value, design.detail, design.evidence]).toEqual(["value", 0.5, "2 of 4 eligible requirements", "observed"]);
    const exec = cards.find((c) => c.id === "execution")!;
    expect([exec.state, exec.value, exec.reason]).toEqual(["unknown", null, "Execution evidence is not materialised."]);
  });
  it("escape count carries a caveat when defects are unclassified and critical is Unknown without a severity mapping", () => {
    const m = { ...emptyMappings(), defect_type: ["Bug"] };
    const mk = (key: string) => ({ key, summary: key, projectKey: "P", squad: null, assigneeName: null, createdAt: new Date("2026-10-10T00:00:00Z"), resolutionDate: null, statusName: "To Do", severity: null, parentKey: null, service: null, labels: [], history: "none" as const, statusEvents: [], resolutionEvents: [], foundByKeys: [], incidentLink: false, classification: null, releaseIds: [] });
    const s = summarizeDefects({ defects: [mk("P-1"), mk("P-2")], releases: [], categories: { "to do": "new" }, mappings: m, range: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") }, asOf: NOW });
    const cards = headlineCards(base(coverage(), s));
    expect(cards.find((c) => c.id === "volume")!.value).toBe(2);
    expect(cards.find((c) => c.id === "open")!.value).toBe(2);
    expect(cards.find((c) => c.id === "critical")!.state).toBe("unknown");
    // Nothing is classified: the escape figure is Unknown, not a reported zero.
    const esc = cards.find((c) => c.id === "escapes")!;
    expect([esc.state, esc.value, esc.evidence]).toEqual(["unknown", null, "unavailable"]);
    expect(esc.reason).toMatch(/does not show that none escaped/);
    expect(cards.find((c) => c.id === "classified")!.value).toBe(0);
    expect(cards.find((c) => c.id === "reopen")!.reason).toMatch(/backfilled/);
  });
});


// ---- defect scope and empty-state semantics ------------------------------------------------------------------------------------------------
const RANGE = { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") };
const dm = () => ({ ...emptyMappings(), defect_type: ["Bug"] });
const mkDefect = (key: string, o: Record<string, unknown> = {}) => ({ key, summary: key, projectKey: "P", squad: null, assigneeName: null, createdAt: new Date("2026-10-10T00:00:00Z"), resolutionDate: null, statusName: "To Do", severity: null, parentKey: null, service: null, labels: [], history: "none" as const, statusEvents: [], resolutionEvents: [], foundByKeys: [], incidentLink: false, classification: null, releaseIds: [], ...o });
const klass = { id: 1, stage: "production_escape" as const, productionImpact: "confirmed" as const, releaseVersionId: 1, basis: "Customer reported in production.", decidedAt: new Date("2026-10-20T00:00:00Z") };
const sum = (defects: ReturnType<typeof mkDefect>[]) => summarizeDefects({ defects, releases: [], categories: { "to do": "new" }, mappings: dm(), range: RANGE, asOf: NOW });
const cardsFor = (defects: ReturnType<typeof mkDefect>[], scope: "organisation" | "visible" | "none") => headlineCards({ ...base(coverage()), defects: { status: "ok" as const, ...defectsPart(sum(defects), scope) } });
const card = (cs: ReturnType<typeof headlineCards>, id: string) => cs.find((c) => c.id === id)!;

describe("defect cards: scope wording", () => {
  it("an unrestricted viewer with no defects gets an organisation zero with no scope wording", () => {
    const cs = cardsFor([], "organisation");
    expect(card(cs, "volume")).toMatchObject({ state: "value", value: 0, evidence: "observed", detail: "Created inside the chosen period" });
    expect(card(cs, "open").detail).toBe("All periods, as of now");
  });
  it("a restricted viewer with zero visible defects gets a scoped zero that says what is excluded and is not an organisation total", () => {
    const cs = cardsFor([], "visible");
    for (const id of ["volume", "open"]) {
      const c = card(cs, id);
      expect([c.state, c.value]).toEqual(["value", 0]);
      expect(c.detail).toMatch(/^0 defects in your visible scope\./);
      expect(c.detail).toMatch(/no assignee, or assigned outside your visible people/);
      expect(c.detail).not.toMatch(/organi[sz]ation/i);
    }
  });
  it("a restricted viewer with visible defects sees the count labelled as their scope, with no hidden count anywhere", () => {
    const cs = cardsFor([mkDefect("P-1"), mkDefect("P-2")], "visible");
    expect(card(cs, "volume")).toMatchObject({ value: 2, detail: "Created inside the chosen period (your visible scope)" });
    expect(JSON.stringify(cs)).not.toMatch(/hidden|outside your scope: \d/i);
  });
  it("a restricted viewer with no visible people (unresolved scope) gets Restricted on every defect card, never an observed zero", () => {
    const cs = cardsFor([], "none").filter((c) => c.group === "defects");
    expect(cs).toHaveLength(6);
    for (const c of cs) {
      expect([c.state, c.value, c.evidence], c.id).toEqual(["restricted", null, "unavailable"]);
      expect(c.reason, c.id).toMatch(/No people are visible to you/);
    }
  });
  it("the scope 'none' part wins even if the loader returned defects", () => {
    const p = defectsPart(sum([mkDefect("P-1")]), "none");
    expect(p.available).toBe(false);
    expect(p.scope).toBe("none");
  });
  it("a missing defect mapping stays Unavailable-style Unknown, whatever the scope", () => {
    const cs = headlineCards(base()).filter((c) => c.group === "defects");
    expect(cs.every((c) => c.state === "unknown" && c.value === null)).toBe(true);
  });
});

describe("defect cards: production escapes", () => {
  it("no defects in the period: Unknown with a 'nothing to classify' reason", () => {
    const c = card(cardsFor([], "organisation"), "escapes");
    expect([c.state, c.value]).toEqual(["unknown", null]);
    expect(c.reason).toMatch(/nothing to classify/);
    expect(card(cardsFor([], "visible"), "escapes").reason).toMatch(/in your visible scope/);
  });
  it("defects but no classification: Unknown, explicitly not 'none escaped'", () => {
    const c = card(cardsFor([mkDefect("P-1")], "organisation"), "escapes");
    expect([c.state, c.value]).toEqual(["unknown", null]);
    expect(c.reason).toMatch(/does not show that none escaped/);
  });
  it("some classified: the confirmed count is shown as incomplete, with a 'at least' detail", () => {
    const c = card(cardsFor([mkDefect("P-1", { classification: klass }), mkDefect("P-2")], "organisation"), "escapes");
    expect([c.state, c.value, c.evidence]).toEqual(["value", 1, "incomplete"]);
    expect(c.detail).toMatch(/^At least 1 confirmed; 1 of 2 defects/);
  });
  it("all classified, none an escape: a reported zero with classification evidence", () => {
    const none = { ...klass, stage: "pre_release" as const, productionImpact: "none" as const };
    const c = card(cardsFor([mkDefect("P-1", { classification: none })], "organisation"), "escapes");
    expect([c.state, c.value, c.evidence]).toEqual(["value", 0, "reported"]);
  });
  it("severity is never read as an escape and no classification stays Unknown even for a 'critical'-looking defect", () => {
    const c = card(cardsFor([mkDefect("P-1", { severity: "Critical" })], "organisation"), "escapes");
    expect(c.state).toBe("unknown");
  });
});

describe("defect cards: reopen without history and freshness labels", () => {
  it("missing changelog history keeps reopen Unknown", () => {
    const c = card(cardsFor([mkDefect("P-1", { statusName: "Done" })], "organisation"), "reopen");
    expect([c.state, c.value]).toEqual(["unknown", null]);
  });
  it("an unmaterialised defects snapshot is described as separate from the live Jira counts; other datasets are unchanged", () => {
    const rows = freshnessRows(undefined, undefined, false, NOW);
    const d = rows.find((r) => r.dataset === "defects")!;
    expect(d.status).toBe("none");
    expect(d.statusText).toBe("No snapshot yet (counts are live)");
    expect(d.stalenessText).toMatch(/read live from Jira/);
    expect(d.lastSuccessAt).toBeNull();
    expect(rows.find((r) => r.dataset === "jira_links")!.statusText).toBe("Not materialised yet");
  });
  it("a restricted viewer's defects row still reveals no item count", () => {
    expect(freshnessRows(undefined, undefined, true, NOW).find((r) => r.dataset === "defects")!.itemCount).toBeNull();
  });
});
