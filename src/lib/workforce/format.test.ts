import { describe, expect, it } from "vitest";
import type { TeamRow } from "./analysis";
import { committedText, deliveryText, fmtHours, gapText, netText, sortTeamRows, teamPeriodCsv } from "./format";

const r = (team: string, o: Partial<TeamRow> = {}): TeamRow => ({
  team, period: { start: "2026-03-02", end: "2026-03-13" }, status: "complete", members: 2, knownMembers: 2, completenessPct: 100, grossHours: 160, unavailableHours: 0, netHours: 160,
  nonDeliveryHours: 0, deliveryHours: 160, committedHours: 100, unallocatedHours: 60, gap: { kind: "value", hours: 60, sign: "headroom" }, confidence: "high", confidenceReasons: [], sources: ["manual"], ...o,
});
const noGap: TeamRow["gap"] = { kind: "not_comparable", reason: "no_committed_demand", message: "x" };

describe("gap wording never relies on colour", () => {
  it("has a symbol and a word for every sign", () => {
    expect(gapText({ kind: "value", hours: 12.5, sign: "headroom" })).toEqual({ symbol: "▲", word: "Headroom", value: "+12.5 h" });
    expect(gapText({ kind: "value", hours: -8, sign: "shortfall" })).toEqual({ symbol: "▼", word: "Shortfall", value: "−8 h" });
    expect(gapText({ kind: "value", hours: 0, sign: "balanced" }).word).toBe("Balanced");
    expect(gapText(noGap).value).toBe("Not comparable");
  });
});

describe("unknowns are words, never zeroes", () => {
  it("net, committed and hours", () => {
    expect(fmtHours(null)).toBe("Unknown");
    expect(netText(r("a", { status: "incomplete", netHours: 80 }))).toBe("Incomplete (≥ 80 h)");
    expect(netText(r("a", { status: "suppressed", netHours: null }))).toBe("Suppressed");
    expect(netText(r("a", { status: "empty", netHours: 0 }))).toBe("No members");
    expect(committedText(r("a", { committedHours: null }))).toBe("Not recorded");
    expect(committedText(r("a", { committedHours: 0 }))).toBe("0 h");
    expect(deliveryText(r("a", { status: "incomplete", deliveryHours: 64 }))).toBe("Incomplete (≥ 64 h)");
    expect(deliveryText(r("a", { deliveryHours: null }))).toBe("Unknown");
    expect(deliveryText(r("a", { status: "suppressed", deliveryHours: null }))).toBe("Suppressed");
  });
});

describe("sorting", () => {
  const rows = [r("B", { netHours: 50 }), r("A", { netHours: null, gap: noGap }), r("C", { netHours: 200 })];
  it("puts rows without a value last in both directions", () => {
    expect(sortTeamRows(rows, "net", "asc").map((x) => x.team)).toEqual(["B", "C", "A"]);
    expect(sortTeamRows(rows, "net", "desc").map((x) => x.team)).toEqual(["C", "B", "A"]);
    expect(sortTeamRows(rows, "gap", "desc").at(-1)?.team).toBe("A");
  });
  it("sorts by delivery capacity with unknowns last", () => {
    const d = [r("B", { deliveryHours: 50 }), r("A", { deliveryHours: null }), r("C", { deliveryHours: 10 })];
    expect(sortTeamRows(d, "delivery", "asc").map((x) => x.team)).toEqual(["C", "B", "A"]);
  });
  it("does not mutate its input", () => {
    const copy = rows.map((x) => x.team);
    sortTeamRows(rows, "team", "desc");
    expect(rows.map((x) => x.team)).toEqual(copy);
  });
});

describe("CSV export", () => {
  const ctx = { period: { start: "2026-03-02", end: "2026-03-13" }, teams: ["A"], roles: [], generatedAt: "2026-03-01T00:00:00.000Z" };
  it("states the filters, writes unknowns as words, and marks a scenario hypothetical", () => {
    const csv = teamPeriodCsv([{ label: "2026-03", rows: [r("A", { committedHours: null, gap: noGap, unallocatedHours: null })] }], { ...ctx, hypothetical: true });
    expect(csv).toContain("HYPOTHETICAL SCENARIO");
    expect(csv).toContain("# Teams: A");
    expect(csv).toContain("# Roles: all");
    expect(csv).toContain("Non-delivery hours,Delivery capacity hours");
    expect(csv).toContain("Gap = delivery capacity");
    expect(csv).toContain("Not recorded");
    expect(csv).toContain("Not comparable");
    expect(csv).not.toMatch(/,0,Not comparable/);
  });
  it("quotes separators and neutralises spreadsheet formulas in a team name", () => {
    const csv = teamPeriodCsv([{ label: "p", rows: [r('=HYPERLINK("x"),y')] }], ctx);
    expect(csv).toContain(`"'=HYPERLINK(""x""),y"`);
  });
});
