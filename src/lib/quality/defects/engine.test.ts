import { describe, expect, it } from "vitest";
import { emptyMappings, type QualityMappings } from "../mappings";
import { AGE_BUCKETS, ageBucket, analyseDefects, summarizeDefects, type ClassificationInput, type DefectInput, type EngineInput, type ReleaseInput } from "./engine";
import { selectDefects } from "./drilldown";
import { parseClassification } from "./rules";

const d = (day: number, h = 0) => new Date(Date.UTC(2026, 2, day, h)); // March 2026
const RANGE = { from: d(1), to: d(31) };
const ASOF = d(31);
const CATS = { "to do": "new", "in progress": "indeterminate", done: "done", closed: "done", cancelled: "done", reopened: "indeterminate" };
const maps = (o: Partial<QualityMappings> = {}): QualityMappings => ({ ...emptyMappings(), defect_type: ["Bug"], ...o });

let n = 0;
const def = (o: Partial<DefectInput> = {}): DefectInput => ({
  key: `D-${++n}`, summary: "s", projectKey: "D", squad: "Alpha", assigneeName: "Ann", createdAt: d(5), resolutionDate: null, statusName: "To Do", severity: "Major", parentKey: null, service: null, labels: [],
  history: "none", statusEvents: [], resolutionEvents: [], foundByKeys: [], incidentLink: false, classification: null, releaseIds: [], ...o,
});
const cls = (o: Partial<ClassificationInput> = {}): ClassificationInput => ({ id: 1, stage: "post_release", productionImpact: "unknown", releaseVersionId: null, basis: "seen after the release shipped", decidedAt: d(20), ...o });
const rel = (o: Partial<ReleaseInput> = {}): ReleaseInput => ({ id: 1, name: "R1", projectKey: "D", released: true, releaseDate: d(15), deliveredRequirements: 10, requirementReason: null, ...o });
const input = (defects: DefectInput[], o: Partial<EngineInput> = {}): EngineInput => ({ defects, releases: [], categories: CATS, mappings: maps(), range: RANGE, asOf: ASOF, ...o });
const ev = (at: Date, from: string | null, to: string | null) => ({ at, from, to });

describe("availability", () => {
  it("is Unavailable with the mapping reason when no defect type is mapped", () => {
    const s = summarizeDefects(input([def()], { mappings: emptyMappings() }));
    expect(s.available).toBe(false);
    expect(s.unavailableReason).toMatch(/No issue type is mapped as a defect/);
    expect(s.totals.defects).toBe(0);
    expect(s.resolution.result.status).toBe("unknown");
    expect(s.reopen.rate.status).toBe("unknown");
  });
  it("is deterministic: the same input in any order gives the same summary", () => {
    const a = [def({ key: "D-1" }), def({ key: "D-2", severity: null }), def({ key: "D-3", createdAt: d(9) })];
    const x = JSON.stringify(summarizeDefects(input(a)));
    expect(JSON.stringify(summarizeDefects(input([...a].reverse())))).toBe(x);
    expect(JSON.stringify(summarizeDefects(input(a)))).toBe(x);
  });
  it("counts a defect once by issue key", () => {
    const a = def({ key: "D-1" });
    const s = summarizeDefects(input([a, { ...a }]));
    expect(s.totals.defects).toBe(1);
    expect(s.totals.duplicatesCollapsed).toBe(1);
  });
});

describe("volume and severity", () => {
  it("shows a missing severity as Unspecified (never dropped or guessed) and keeps totals consistent", () => {
    const s = summarizeDefects(input([def({ severity: null }), def({ severity: "  " }), def({ severity: "Critical" }), def({ createdAt: d(40) }), def({ createdAt: null })]));
    expect(s.severity.buckets).toEqual([{ name: "Critical", count: 1 }, { name: "Unspecified", count: 2 }]);
    expect(s.volume.total.reduce((a, b) => a + b, 0)).toBe(3);
    expect(s.volume.bySeverity.map((x) => x.name)).toEqual(["Critical", "Unspecified"]);
    expect(s.totals.noCreatedDate).toBe(1);
    expect(s.warnings.join(" ")).toMatch(/no created date/);
  });
  it("buckets by UTC day for short periods and by Monday week for long ones, flagging partial weeks", () => {
    const day = summarizeDefects(input([def({ createdAt: d(5, 23) }), def({ createdAt: d(6, 0) })], { range: { from: d(1), to: d(8) } }));
    expect(day.volume.bucket).toBe("day");
    expect(day.volume.labels).toHaveLength(7);
    expect(day.volume.total[4]).toBe(1); // 2026-03-05 23:00 UTC
    expect(day.volume.total[5]).toBe(1);
    const wk = summarizeDefects(input([def({ createdAt: d(4) })], { range: { from: d(1), to: d(41) } })); // 1 March 2026 is a Sunday
    expect(wk.volume.bucket).toBe("week");
    expect(wk.volume.labels[0]).toBe("2026-02-23");
    expect(wk.volume.partial[0]).toBe(true);
    expect(wk.volume.labels[1]).toBe("2026-03-02");
    expect(wk.volume.total[1]).toBe(1);
  });
});

describe("aging", () => {
  it("uses the documented bucket boundaries", () => {
    expect([0, 7, 8, 14, 15, 30, 31, 60, 61, 90, 91, 400].map(ageBucket)).toEqual(["0-7", "0-7", "8-14", "8-14", "15-30", "15-30", "31-60", "31-60", "61-90", "61-90", "90+", "90+"]);
    expect(AGE_BUCKETS).toHaveLength(6);
  });
  it("counts only open, non-cancelled defects with a known category, and reports the rest", () => {
    const a = (days: number, o: Partial<DefectInput> = {}) => def({ createdAt: new Date(ASOF.getTime() - days * 86_400_000), ...o });
    const s = summarizeDefects(input([a(7), a(8), a(90), a(91), a(3, { statusName: "Done" }), a(3, { statusName: "Cancelled" }), a(3, { statusName: "Weird" }), a(3, { createdAt: null })]));
    expect(s.aging.buckets.map((b) => b.count)).toEqual([1, 1, 0, 0, 1, 1]); // 7 -> 0-7, 8 -> 8-14, 90 -> 61-90, 91 -> 90+
    expect(s.aging.open).toBe(5); // includes the one with no created date
    expect(s.aging.noCreatedDate).toBe(1);
    expect(s.aging.unknownCategory).toBe(1);
  });
  it("critical aging is Unknown when no severity is mapped as critical, and listed separately when it is", () => {
    const list = [def({ severity: "Critical", createdAt: d(1) }), def({ severity: "Minor", createdAt: d(1) })];
    expect(summarizeDefects(input(list)).aging.critical.status).toBe("unknown");
    const s = summarizeDefects(input(list, { mappings: maps({ severity_critical: ["critical"] }) }));
    expect(s.aging.critical.status === "ok" && s.aging.critical.value.open).toBe(1);
    expect(s.aging.critical.status === "ok" && s.aging.critical.value.keys).toEqual([list[0].key]);
  });
});

describe("resolution time", () => {
  it("reports median and p90 with n and counts every exclusion", () => {
    const r = (days: number, o: Partial<DefectInput> = {}) => def({ createdAt: d(2), resolutionDate: new Date(d(2).getTime() + days * 86_400_000), statusName: "Done", ...o });
    const s = summarizeDefects(input([r(1), r(2), r(3), r(4), r(10), r(2, { statusName: "Cancelled" }), r(1, { resolutionDate: d(1) }), def({ statusName: "Done", resolutionDate: null }), def({ createdAt: null, resolutionDate: d(10), statusName: "Done" })]));
    expect(s.resolution.result.status).toBe("ok");
    if (s.resolution.result.status === "ok") {
      expect(s.resolution.result.value.n).toBe(5);
      expect(s.resolution.result.value.medianHours).toBe(3 * 24);
      expect(s.resolution.result.value.p90Hours).toBe(10 * 24);
    }
    expect(s.resolution.excluded).toEqual({ noResolutionDate: 1, cancelled: 1, resolvedBeforeCreated: 1, noCreatedDate: 1 });
    expect(s.resolution.smallSample).toBe(false);
  });
  it("is Unknown, not zero, with nothing eligible; a small n is flagged", () => {
    expect(summarizeDefects(input([def()])).resolution.result.status).toBe("unknown");
    const s = summarizeDefects(input([def({ resolutionDate: d(9), statusName: "Done" })]));
    expect(s.resolution.smallSample).toBe(true);
  });
});

describe("reopen", () => {
  const history = (events: ReturnType<typeof ev>[], o: Partial<DefectInput> = {}) => def({ history: "complete", statusEvents: events, ...o });
  it("is Unknown with the backfill reason when no defect has any history", () => {
    const s = summarizeDefects(input([def({ statusName: "Done", resolutionDate: d(9) })]));
    expect(s.reopen.rate.status).toBe("unknown");
    expect(s.reopen.note).toMatch(/not been backfilled/);
    expect(s.reopen.evidence).toBe("unavailable");
  });
  it("counts a reopen only from a done -> non-done transition with complete history", () => {
    const reopened = history([ev(d(3), "To Do", "In Progress"), ev(d(5), "In Progress", "Done"), ev(d(8), "Done", "Reopened")], { statusName: "Reopened" });
    const stable = history([ev(d(4), "In Progress", "Done")], { statusName: "Done" });
    const s = summarizeDefects(input([reopened, stable]));
    expect(s.reopen.reopened).toBe(1);
    expect(s.reopen.resolvedWithHistory).toBe(2);
    expect(s.reopen.rate).toEqual({ status: "ok", value: 0.5 });
    expect(s.reopen.evidence).toBe("observed");
  });
  it("never infers a reopen from the current status or from done -> done moves", () => {
    const current = history([ev(d(4), "In Progress", "Done")], { statusName: "In Progress" }); // current status alone is not a reopen
    const doneToDone = history([ev(d(4), "In Progress", "Done"), ev(d(6), "Done", "Closed")], { statusName: "Closed" });
    const s = summarizeDefects(input([current, doneToDone]));
    expect(s.reopen.reopened).toBe(0);
    expect(s.reopen.rate).toEqual({ status: "ok", value: 0 });
  });
  it("ignores a reopen before the resolution in the window or after the window", () => {
    const early = history([ev(d(0), "To Do", "Done"), ev(d(1) , "Done", "Reopened"), ev(d(5), "Reopened", "Done")]); // resolved again in window: counted resolved; early reopen precedes
    const late = history([ev(d(5), "In Progress", "Done"), ev(new Date(d(31).getTime() + 1000), "Done", "Reopened")]);
    const s = summarizeDefects(input([early, late]));
    expect(s.reopen.reopened).toBe(0);
  });
  it("marks partial history as history unavailable and incomplete, and leaves those defects out of the rate", () => {
    const ok1 = history([ev(d(4), "In Progress", "Done"), ev(d(6), "Done", "Reopened")]);
    const partial = def({ history: "partial", statusName: "Done", resolutionDate: d(9), statusEvents: [ev(d(4), "In Progress", "Done"), ev(d(6), "Done", "Reopened")] });
    const s = summarizeDefects(input([ok1, partial]));
    expect(s.reopen.rate).toEqual({ status: "ok", value: 1 });
    expect(s.reopen.resolvedWithHistory).toBe(1);
    expect(s.reopen.historyUnavailable).toBe(1);
    expect(s.reopen.evidence).toBe("incomplete");
    expect(s.warnings.join(" ")).toMatch(/history unavailable/);
    expect(s.funnel.reopenedEvidence).toBe("incomplete");
  });
  it("is Unknown when only partial histories exist", () => {
    const s = summarizeDefects(input([def({ history: "partial", statusName: "Done", resolutionDate: d(9) })]));
    expect(s.reopen.rate.status).toBe("unknown");
    expect(s.reopen.evidence).toBe("incomplete");
  });
  it("reports statuses it cannot classify instead of guessing", () => {
    const x = history([ev(d(4), "In Progress", "Mystery")]);
    expect(summarizeDefects(input([x])).warnings.join(" ")).toMatch(/Mystery/);
  });
});

describe("discovery, stages and escapes", () => {
  it("the five stage buckets sum to the defect count, with an unclassified bucket and an unknown discovery count", () => {
    const list = [
      def({ classification: cls({ stage: "pre_release" }) }), def({ classification: cls({ stage: "known_accepted", productionImpact: "none" }) }), def({ classification: cls({ stage: "post_release" }) }),
      def({ classification: cls({ stage: "production_escape", productionImpact: "confirmed", releaseVersionId: 1 }) }), def(), def({ foundByKeys: ["T-1"] }),
    ];
    const s = summarizeDefects(input(list));
    expect(s.stages.buckets.map((b) => b.count)).toEqual([1, 1, 1, 1, 2]);
    expect(s.stages.buckets.reduce((a, b) => a + b.count, 0)).toBe(s.stages.total);
    expect(s.stages.total).toBe(6);
    expect(s.stages.foundByTest).toBe(1);
    expect(s.stages.unknownDiscovery).toBe(1); // the plain unclassified one: no test link and no classification
  });
  it("duplicate link rows count once", () => {
    const x = def({ foundByKeys: ["T-1", "T-1", "T-1"] });
    expect(analyseDefects(input([x])).analyses[0].foundByKeys).toEqual(["T-1"]);
    expect(summarizeDefects(input([x])).stages.foundByTest).toBe(1);
  });
  it("known accepted and post-release defects are never escapes; only a confirmed escape classification is", () => {
    const s = summarizeDefects(input([
      def({ classification: cls({ stage: "known_accepted", productionImpact: "confirmed" }) }), def({ classification: cls({ stage: "post_release", productionImpact: "confirmed" }) }),
      def({ classification: cls({ stage: "production_escape", productionImpact: "confirmed", releaseVersionId: 1 }) }),
    ], { releases: [rel()] }));
    expect(s.escapes.confirmed).toBe(1);
    expect(s.escapes.postRelease).toBe(1);
    expect(s.escapes.knownAccepted).toBe(1);
    expect(s.escapes.byRelease).toEqual([{ releaseId: 1, name: "R1", count: 1 }]);
  });
  it("a corrupt escape row (no confirmed impact or no release) can never inflate the count", () => {
    const s = summarizeDefects(input([def({ classification: cls({ stage: "production_escape", productionImpact: "unknown", releaseVersionId: 1 }) }), def({ classification: cls({ stage: "production_escape", productionImpact: "confirmed", releaseVersionId: null }) })]));
    expect(s.escapes.confirmed).toBe(0);
  });
  it("suggestions need a mapped signal and an absent classification, are inferred, and are never counted as escapes", () => {
    const withIncident = def({ incidentLink: true }), withLabel = def({ labels: ["Prod-Impact"] }), classified = def({ incidentLink: true, classification: cls() }), plain = def();
    const unmappedSignals = summarizeDefects(input([withIncident, withLabel]));
    expect(unmappedSignals.suggestions.status).toBe("unknown");
    const s = summarizeDefects(input([withIncident, withLabel, classified, plain], { mappings: maps({ link_incident: ["Problem/Incident"], label_production_impact: ["prod-impact"] }) }));
    expect(s.suggestions).toEqual({ status: "ok", value: { count: 2, incidentLink: 1, productionLabel: 1, evidence: "inferred" } });
    expect(s.escapes.confirmed).toBe(0);
    const analyses = analyseDefects(input([withIncident, withLabel, classified, plain], { mappings: maps({ link_incident: ["Problem/Incident"], label_production_impact: ["prod-impact"] }) })).analyses;
    expect(selectDefects(analyses, "suggestions").map((a) => a.key).sort()).toEqual([withIncident.key, withLabel.key].sort());
  });
});

describe("release metrics", () => {
  const assoc = (o: Partial<DefectInput> = {}) => def({ releaseIds: [1], ...o });
  it("escape rate is Unknown when no defect is associated, so the release is not listed", () => {
    expect(summarizeDefects(input([def()], { releases: [rel()] })).releases.rows).toEqual([]);
  });
  it("escape rate = confirmed escapes / associated defects, with the classified share and an incomplete warning", () => {
    const esc = assoc({ classification: cls({ stage: "production_escape", productionImpact: "confirmed", releaseVersionId: 1 }) });
    const s = summarizeDefects(input([esc, assoc(), assoc(), assoc({ classification: cls({ stage: "post_release" }) })], { releases: [rel()] }));
    const r = s.releases.rows[0];
    expect(r.defects).toBe(4);
    expect(r.escapes).toBe(1);
    expect(r.escapeRate).toEqual({ status: "ok", value: 0.25 });
    expect(r.classified).toBe(2);
    expect(r.classifiedShare).toBe(0.5);
    expect(r.evidence).toBe("incomplete");
    expect(r.limitations.join(" ")).toMatch(/Only 2 of 4/);
    expect(r.postRelease).toBe(1);
  });
  it("a fully classified release has reported evidence and no completeness warning", () => {
    const s = summarizeDefects(input([assoc({ classification: cls({ stage: "pre_release", productionImpact: "none" }) })], { releases: [rel()] }));
    expect(s.releases.rows[0].evidence).toBe("reported");
    expect(s.releases.rows[0].limitations).toEqual([]);
  });
  it("density is Unknown without a defensible denominator and is per release", () => {
    const noMapping = rel({ deliveredRequirements: null, requirementReason: "No issue type is mapped as a requirement." });
    const s = summarizeDefects(input([assoc()], { releases: [noMapping] }));
    expect(s.releases.rows[0].density).toEqual({ status: "unknown", reason: "No issue type is mapped as a requirement." });
    expect(summarizeDefects(input([assoc()], { releases: [rel({ deliveredRequirements: 0 })] })).releases.rows[0].density.status).toBe("unknown");
    expect(summarizeDefects(input([assoc(), assoc()], { releases: [rel({ deliveredRequirements: 8 })] })).releases.rows[0].density).toEqual({ status: "ok", value: 0.25 });
  });
  it("flags releases as not comparable when scope sizes differ by more than 2x or evidence is incomplete, with the limitation shown", () => {
    const cl = () => cls({ stage: "pre_release", productionImpact: "none" });
    const big = Array.from({ length: 7 }, () => def({ releaseIds: [1], classification: cl() }));
    const mid = Array.from({ length: 3 }, () => def({ releaseIds: [2], classification: cl() }));
    const small = [def({ releaseIds: [3], classification: cl() })];
    const s = summarizeDefects(input([...big, ...mid, ...small], { releases: [rel({ id: 1, name: "Big" }), rel({ id: 2, name: "Mid" }), rel({ id: 3, name: "Small" })] }));
    expect(s.releases.comparable).toBe(false);
    expect(s.releases.limitation).toMatch(/more than 2x/);
    const by = Object.fromEntries(s.releases.rows.map((r) => [r.name, r]));
    expect(by.Big.comparable).toBe(false);
    expect(by.Small.comparable).toBe(false);
    expect(by.Mid.comparable).toBe(true);
    const similar = summarizeDefects(input([def({ releaseIds: [1], classification: cl() }), def({ releaseIds: [2], classification: cl() })], { releases: [rel({ id: 1 }), rel({ id: 2, name: "R2" })] }));
    expect(similar.releases.comparable).toBe(true);
    expect(similar.releases.limitation).toBeNull();
    const incomplete = summarizeDefects(input([def({ releaseIds: [1] }), def({ releaseIds: [2] })], { releases: [rel({ id: 1 }), rel({ id: 2, name: "R2" })] }));
    expect(incomplete.releases.comparable).toBe(false);
    expect(incomplete.releases.limitation).toMatch(/unclassified/);
  });
});

describe("patterns and funnel", () => {
  it("lists repeated epic, service and label candidates at the threshold only, with example keys", () => {
    const list = [1, 2, 3].map(() => def({ parentKey: "EP-1", service: "pay", labels: ["flaky"] })).concat([def({ parentKey: "EP-2", labels: ["flaky"] })]);
    const s = summarizeDefects(input(list));
    expect(s.patterns.candidates.map((p) => `${p.kind}:${p.value}:${p.count}`)).toEqual(["label:flaky:4", "epic:EP-1:3", "service:pay:3"]);
    expect(s.patterns.candidates[0].exampleKeys.length).toBeLessThanOrEqual(5);
    expect(summarizeDefects(input(list, { params: { patternMin: 4 } })).patterns.candidates.map((p) => p.value)).toEqual(["flaky"]);
    expect(s.patterns.note).toMatch(/never a cause/);
  });
  it("funnel counts current states and takes reopened from history", () => {
    const s = summarizeDefects(input([def(), def({ statusName: "In Progress" }), def({ statusName: "Done", resolutionDate: d(9) }), def({ statusName: "Cancelled" }), def({ statusName: "Weird" })]));
    expect(s.funnel).toMatchObject({ created: 5, inProgress: 1, resolved: 1, cancelled: 1, unknownCategory: 1 });
    expect(s.funnel.reopened.status).toBe("unknown");
  });
});

describe("drilldown selection and rules", () => {
  it("never selects more than the filtered set and orders deterministically", () => {
    const a = analyseDefects(input([def({ key: "D-9" }), def({ key: "D-1" }), def({ key: "D-5", createdAt: d(40) })])).analyses;
    expect(selectDefects(a, "list").map((x) => x.key)).toEqual(["D-1", "D-9"]);
    expect(selectDefects(a, "patterns")).toEqual([]);
  });
  it("classification rules mirror the database CHECKs", () => {
    const ok = { defectKey: "ABC-1", stage: "post_release", productionImpact: "unknown", basis: "seen by a customer after release" };
    expect(parseClassification(ok).ok).toBe(true);
    expect(parseClassification({ ...ok, stage: "production_escape", productionImpact: "confirmed" }).ok).toBe(false); // needs a release
    expect(parseClassification({ ...ok, stage: "production_escape", productionImpact: "none", releaseVersionId: 3 }).ok).toBe(false);
    expect(parseClassification({ ...ok, stage: "production_escape", productionImpact: "confirmed", releaseVersionId: 3 }).ok).toBe(true);
    expect(parseClassification({ ...ok, stage: "pre_release", productionImpact: "confirmed" }).ok).toBe(false);
    expect(parseClassification({ ...ok, basis: "too short" }).ok).toBe(false);
    expect(parseClassification({ ...ok, basis: "x".repeat(501) }).ok).toBe(false);
    expect(parseClassification({ ...ok, stage: "unclassified" }).ok).toBe(false);
    expect(parseClassification({ ...ok, defectKey: "not a key" }).ok).toBe(false);
  });
});
