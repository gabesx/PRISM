import { describe, expect, it } from "vitest";
import { chronological, compareReleases, MAX_COMPARED_RELEASES, trendOf, type ComparisonInput } from "./comparison";

const row = (id: number, over: Partial<ComparisonInput> = {}): ComparisonInput => ({
  releaseId: id, projectKey: "P", name: `R${id}`, released: true, date: `2026-0${Math.min(id, 9)}-01`, scopeSize: 20,
  coverage: { design: 0.8, execution: 0.6, source: "current", takenAt: null, evidence: "observed" }, regression: { state: "ok", completion: 0.9, takenAt: "2026-01-01" },
  defects: { available: true, total: 4, bySeverity: [{ name: "Major", count: 4 }] }, escapes: 1, classification: { share: 1, classified: 4, total: 4 }, verdictHistory: [], incompleteReasons: [], ...over,
});

describe("release comparison", () => {
  it("orders oldest first and bounds the set to 12 releases", () => {
    const many = Array.from({ length: 15 }, (_, i) => row(i + 1, { date: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String(i + 10).padStart(2, "0")}` }));
    expect(compareReleases(many).rows).toHaveLength(MAX_COMPARED_RELEASES);
    expect(chronological([row(2, { date: "2026-02-01" }), row(1, { date: "2026-01-01" }), row(3, { date: null })]).map((r) => r.releaseId)).toEqual([1, 2, 3]);
  });
  it("comparable releases carry no limitation", () => {
    const c = compareReleases([row(1), row(2), row(3)]);
    expect(c.rows.every((r) => r.comparable)).toBe(true);
    expect(c.pairs.every((p) => p.comparable)).toBe(true);
    expect(c.limitation).toBeNull();
    expect(trendOf(c, "design").limitation).toBeNull();
  });
  it("scope sizes that differ by more than 2x are not comparable, with the reason", () => {
    const c = compareReleases([row(1, { scopeSize: 10 }), row(2, { scopeSize: 21 }), row(3, { scopeSize: 10 })]);
    expect(c.pairs[0]).toMatchObject({ comparable: false });
    expect(c.pairs[0].reason).toMatch(/more than 2x/);
    expect(c.limitation).toMatch(/Do not read a trend/);
    // exactly 2x is still comparable
    expect(compareReleases([row(1, { scopeSize: 10 }), row(2, { scopeSize: 20 })]).pairs[0].comparable).toBe(true);
  });
  it("a row far from the typical size is flagged on its own row", () => {
    const c = compareReleases([row(1, { scopeSize: 20 }), row(2, { scopeSize: 22 }), row(3, { scopeSize: 100 })]);
    expect(c.rows.find((r) => r.releaseId === 3)).toMatchObject({ comparable: false });
    expect(c.rows.find((r) => r.releaseId === 3)!.reasons.join(" ")).toMatch(/differs by more than 2x/);
    expect(c.rows.find((r) => r.releaseId === 1)!.comparable).toBe(true);
  });
  it("incomplete evidence and a release with no data are not comparable", () => {
    const c = compareReleases([row(1), row(2, { incompleteReasons: ["2 associated defect(s) are unclassified"] }), row(3, { scopeSize: 0, coverage: { design: null, execution: null, source: "none", takenAt: null, evidence: "unavailable" }, defects: { available: true, total: 0, bySeverity: [] } })]);
    expect(c.rows[1].comparable).toBe(false);
    expect(c.rows[1].reasons[0]).toMatch(/Evidence is incomplete: 2 associated/);
    expect(c.rows[2].comparable).toBe(false);
    expect(c.rows[2].reasons[0]).toMatch(/no data/);
    expect(c.pairs.every((p) => !p.comparable)).toBe(true);
  });
  it("a trend through incomparable rows always carries the limitation text; Unknown values stay null, never zero", () => {
    const c = compareReleases([row(1), row(2, { scopeSize: 100, coverage: { design: null, execution: null, source: "none", takenAt: null, evidence: "unavailable" } }), row(3)]);
    for (const m of ["design", "execution", "regression", "defects", "escapes", "classification"] as const) {
      const t = trendOf(c, m);
      expect(t.limitation, m).toMatch(/cannot be compared/);
    }
    const t = trendOf(c, "design");
    expect(t.points.map((p) => p.value)).toEqual([0.8, null, 0.8]);
    expect(t.limitation).toMatch(/Unknown, not zero/);
    expect(t.points.map((p) => p.comparableToPrevious)).toEqual([null, false, false]);
  });
  it("a single release is not a trend, and an empty set says so", () => {
    expect(trendOf(compareReleases([row(1)]), "design").limitation).toMatch(/single release/i);
    expect(compareReleases([]).limitation).toMatch(/No release/);
    expect(compareReleases([row(1)]).limitation).toMatch(/nothing to compare/);
  });
  it("never ranks: no rank or order-by-quality field exists, and the note says so", () => {
    const c = compareReleases([row(1), row(2)]);
    expect(c.note).toMatch(/not ranked/);
    expect(JSON.stringify(c.rows[0])).not.toMatch(/rank|score/i);
  });
});
