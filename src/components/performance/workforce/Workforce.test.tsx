import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { TeamRow } from "@/lib/workforce/analysis";
import { ConfidenceBadge, GapCell, Unavailable } from "./shared";
import { Methodology, PeopleTab, RolesTab } from "./Tabs";
import type { WorkforceView } from "@/lib/workforce/load";

const html = (n: React.ReactElement) => renderToStaticMarkup(n);

describe("GapCell: sign is symbol + word + value, not colour", () => {
  it("headroom, shortfall, balanced and not comparable", () => {
    expect(html(<GapCell gap={{ kind: "value", hours: 20, sign: "headroom" }} />)).toMatch(/▲.*\+20 h.*Headroom/);
    expect(html(<GapCell gap={{ kind: "value", hours: -20, sign: "shortfall" }} />)).toMatch(/▼.*−20 h.*Shortfall/);
    expect(html(<GapCell gap={{ kind: "value", hours: 0, sign: "balanced" }} />)).toContain("Balanced");
    const nc = html(<GapCell gap={{ kind: "not_comparable", reason: "no_committed_demand", message: "No plan recorded" }} />);
    expect(nc).toContain("Not comparable");
    expect(nc).toContain("No plan recorded");
    expect(nc).not.toMatch(/\b0 h\b/);
  });
});

describe("states", () => {
  it("unavailable data says so and why", () => {
    const h = html(<Unavailable what="Skills" reason="No source." />);
    expect(h).toContain("Skills: unavailable.");
    expect(h).toContain("No source.");
  });
  it("confidence is text", () => expect(html(<ConfidenceBadge level="low" reasons={["Only 50%."]} />)).toContain("Low confidence"));
  it("the methodology names source and limits for every metric", () => {
    const h = html(<Methodology />);
    for (const m of ["Gross capacity", "Unavailable time", "Net available capacity", "Delivery capacity", "Committed demand", "Capacity gap", "Confidence", "Roles"]) expect(h).toContain(m);
    expect(h.match(/Source:/g)?.length).toBe(8);
    expect(h.match(/Limits:/g)?.length).toBe(8);
    expect(h).toContain("Delivery capacity minus committed delivery demand");
    expect(h).toContain("Team leads record it monthly");
  });
});

const row = (o: Partial<TeamRow> = {}): TeamRow => ({
  team: "A", period: { start: "2026-03-02", end: "2026-03-13" }, status: "complete", members: 3, knownMembers: 3, completenessPct: 100, grossHours: 240, unavailableHours: 0, netHours: 240,
  nonDeliveryHours: 0, deliveryHours: 240, committedHours: null, unallocatedHours: null, gap: { kind: "not_comparable", reason: "no_committed_demand", message: "x" }, confidence: "medium", confidenceReasons: [], sources: [], ...o,
});
const view = (o: Partial<WorkforceView> = {}): WorkforceView => ({
  generatedAt: "2026-03-01T00:00:00.000Z", period: { start: "2026-03-02", end: "2026-03-13" }, granularity: "week", restricted: false, individualAccess: false,
  filters: { teams: ["A"], availableTeams: ["A"], roles: [], availableRoles: ["QA"], employmentStatus: { value: "active", note: "" }, skill: { available: false, reason: "none" } }, truncated: false,
  totals: { teams: 1, reportedTeams: 1, suppressedTeams: 0, members: 3, grossHours: 240, unavailableHours: 0, netHours: 240, nonDeliveryHours: 0, deliveryHours: 240, committedHours: null, gapHours: null, comparableTeams: 0, complete: true, completenessPct: 100, confidence: "medium" },
  teams: [row()], periods: [],
  roles: { rows: [{ role: "QA", declared: true, people: 3, netHours: 240, unknownPeople: 0, teams: 1, suppressed: false, singlePersonTeams: 0 }, { role: "Backend", declared: true, people: null, netHours: null, unknownPeople: null, teams: null, suppressed: true, singlePersonTeams: null }],
    cells: [{ team: "A", role: "QA", people: 3, suppressed: false, singlePerson: false }, { team: "A", role: "Backend", people: 1, suppressed: false, singlePerson: true }], declaredPeople: 3, undeclaredPeople: 0 },
  people: null, skills: { available: false, reason: "No skills source exists." },
  demand: { committed: { available: true, source: "" }, forecast: { available: false, reason: "" }, historical: { available: false, reason: "" } }, warnings: [],
  freshness: { membershipsUpdatedAt: null, schedulesUpdatedAt: null, adjustmentsUpdatedAt: null, stale: false }, ...o,
});

describe("Roles tab", () => {
  const h = html(<RolesTab view={view()} />);
  it("marks single-person dependencies in words, suppresses small groups, and says skills are unavailable", () => {
    expect(h).toContain("1 (single-person)");
    expect(h).toContain("Fewer than 3 people: suppressed at your access level.");
    expect(h).toContain("Skills and competencies: unavailable.");
    expect(h).toContain("No skills source exists.");
  });
  it("has captions and scoped headers (an accessible data view)", () => {
    expect(h).toContain("<caption");
    expect(h).toContain('<th scope="col"');
    expect(h).toContain('<th scope="row"');
  });
});

describe("People tab", () => {
  it("without individual access shows an explanation, no names", () => {
    const h = html(<PeopleTab view={view()} />);
    expect(h).toContain("Per-person view: unavailable.");
    expect(h).toContain("capacity.view_individual");
  });
  it("with access lists people alphabetically, writes unknown capacity as a word, and never ranks", () => {
    const people = [
      { jiraUserId: 2, name: "Zed", role: "QA", level: null, teams: [{ team: "A", sharePct: 100 }], grossHours: 0, unavailableHours: 0, netHours: 0, nonDeliveryHours: 0, deliveryHours: 0, status: "unknown" as const, flags: [] },
      { jiraUserId: 1, name: "Amy", role: null, level: "Senior", teams: [{ team: "A", sharePct: 50 }], grossHours: 80, unavailableHours: 8, netHours: 72, nonDeliveryHours: 0, deliveryHours: 72, status: "known" as const, flags: [] },
    ];
    const h = html(<PeopleTab view={view({ individualAccess: true, people })} />);
    expect(h.indexOf("Amy")).toBeLessThan(h.indexOf("Zed"));
    expect(h).toContain("Unknown");
    expect(h).toContain("Not declared");
    expect(h).toContain("A (50%)");
    expect(h).toContain("Nothing here scores, ranks or labels a person");
  });
});
