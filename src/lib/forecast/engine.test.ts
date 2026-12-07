import { describe, expect, it } from "vitest";
import { runForecast, median, type ForecastInput, type SprintObs } from "./engine";

let n = 0;
const obs = (delivered: number, hours: number, o: Partial<SprintObs> = {}): SprintObs => ({ id: ++n, name: `S${n}`, endDate: `2026-0${1 + (n % 9)}-15`, committedPoints: delivered + 4, deliveredPoints: delivered, carryOverPoints: 4, deliveryHours: hours, capacityComplete: true, evidence: "reconstructed", ...o });
const hist = (): SprintObs[] => [obs(20, 100), obs(24, 100), obs(30, 100), obs(26, 100), obs(22, 100), obs(28, 100)]; // rates .20 .24 .30 .26 .22 .28
const input = (o: Partial<ForecastInput["target"]> = {}, h: SprintObs[] = hist(), age: number | null = 10): ForecastInput => ({
  asOf: "2026-06-01", dataAgeHours: age, history: h,
  target: { start: "2026-06-01", end: "2026-06-14", deliveryHours: 100, capacityComplete: true, demandPoints: 25, weeklyHours: [{ weekEnd: "2026-06-07", hours: 50 }, { weekEnd: "2026-06-14", hours: 50 }], ...o },
});

describe("forecast", () => {
  it("is deterministic: identical input, identical output, and the input is not modified", () => {
    const i = input();
    const frozen = JSON.stringify(i);
    expect(runForecast(i)).toEqual(runForecast(JSON.parse(frozen)));
    expect(JSON.stringify(i)).toBe(frozen);
  });

  it("uses the observed rates as low / typical / high scenarios, in story points", () => {
    const r = runForecast(input());
    expect(r.status).toBe("ok");
    expect(r.scenarios?.map((s) => [s.name, s.completablePoints])).toEqual([["low", 20], ["typical", 25], ["high", 30]]);
    expect(r.scenarios?.map((s) => s.surplusPoints)).toEqual([-5, 0, 5]);
    expect(r.outlook).toBe("fits_typical");
    expect(r.method.description).toMatch(/no story point is converted into hours/);
  });

  it("classifies the outlook at each boundary", () => {
    expect(runForecast(input({ demandPoints: 20 })).outlook).toBe("fits_all_scenarios");
    expect(runForecast(input({ demandPoints: 25.01 })).outlook).toBe("needs_best_case");
    expect(runForecast(input({ demandPoints: 30.01 })).outlook).toBe("exceeds_all_scenarios");
  });

  it("projects when demand is reached per scenario and the risk window", () => {
    const r = runForecast(input({ demandPoints: 25 }));
    expect(r.scenarios?.map((s) => s.reachedBy)).toEqual([null, "2026-06-14", "2026-06-14"]);
    expect(r.riskWindow).toMatchObject({ from: "2026-06-14", to: null });
    expect(runForecast(input({ demandPoints: 10 })).riskWindow).toBeNull();
  });

  it("applies past carry-over shares to the demand, as a range", () => {
    const r = runForecast(input());
    expect(r.carryOver?.typicalPoints).toBeGreaterThan(0);
    expect(r.carryOver!.lowPoints).toBeLessThanOrEqual(r.carryOver!.typicalPoints);
    expect(r.carryOver!.typicalPoints).toBeLessThanOrEqual(r.carryOver!.highPoints);
  });

  it("flags demand above or below the typical committed scope", () => {
    expect(runForecast(input({ demandPoints: 45 })).demand.trend).toBe("above");
    expect(runForecast(input({ demandPoints: 10 })).demand.trend).toBe("below");
    expect(runForecast(input({ demandPoints: 28 })).demand.trend).toBe("in_line");
  });

  it("reports capacity against the typical historical capacity", () => {
    expect(runForecast(input({ deliveryHours: 80 })).capacity.vsHistoryPct).toBe(-20);
  });

  it("gives a capacity gap in hours only when demand was planned in hours", () => {
    expect(runForecast(input()).capacityGapHours).toBeNull();
    expect(runForecast(input({ demandHours: 120 })).capacityGapHours).toBe(20);
  });
});

describe("insufficient data is stated, never smoothed over", () => {
  it.each([
    ["no history", input({}, [])],
    ["two sprints", input({}, hist().slice(0, 2))],
  ])("%s", (_n, i) => {
    const r = runForecast(i);
    expect(r).toMatchObject({ status: "insufficient_data", scenarios: null, outlook: null });
    expect(r.confidence.level).toBe("insufficient_data");
    expect(r.reasons[0]).toMatch(/at least 3/);
  });
  it("excludes sprints with unknown capacity, missing deliveries or incomplete history, and says why", () => {
    const h = [...hist().slice(0, 3), obs(10, 100, { capacityComplete: false }), obs(10, 0), obs(10, 100, { evidence: "incomplete" }), obs(10, 100, { deliveredPoints: null })];
    const r = runForecast(input({}, h));
    expect(r.status).toBe("ok");
    expect(r.sample.used).toBe(3);
    expect(r.sample.excluded.map((e) => e.reason).sort()).toEqual([
      "Capacity for that sprint is not fully known.", "That sprint had no delivery hours.", "Sprint history is incomplete.", "Delivered points are not available for this sprint.",
    ].sort());
  });
  it("refuses when the target capacity is unknown, incomplete, zero or demand is missing", () => {
    expect(runForecast(input({ deliveryHours: null })).status).toBe("insufficient_data");
    expect(runForecast(input({ capacityComplete: false })).reasons.join()).toMatch(/lower bound/);
    expect(runForecast(input({ deliveryHours: 0 })).reasons.join()).toMatch(/zero delivery hours/);
    expect(runForecast(input({ demandPoints: null })).reasons.join()).toMatch(/Demand/);
  });
});

describe("confidence", () => {
  it("is high with 6 stable, rebuilt, fresh sprints", () => {
    const s = hist().map((h, k) => ({ ...h, deliveredPoints: 24 + (k % 2) }));
    const r = runForecast(input({}, s));
    expect(r.confidence.level).toBe("high");
    expect(r.confidence.score).toBe(6);
  });
  it("drops with a thin sample, stale data and unstable rates; names each factor", () => {
    const r = runForecast(input({}, [obs(5, 100), obs(40, 100), obs(12, 100)], 200));
    expect(r.confidence.level).toBe("low");
    expect(r.confidence.factors.map((f) => f.points)).toEqual([1, 0, 0, 1]);
  });
  it("is low when freshness is unknown", () => {
    const r = runForecast(input({}, hist(), null));
    expect(r.confidence.factors.find((f) => f.name === "Data freshness")?.points).toBe(0);
  });
  it("sits on the medium/high cutoff: score 5 is high, score 4 is medium", () => {
    const stale = runForecast(input({}, hist(), 100)); // loses only the freshness point
    expect(stale.confidence.score).toBe(5);
    expect(stale.confidence.level).toBe("high");
    const inferred = runForecast(input({}, hist().map((h, k) => (k === 0 ? { ...h, evidence: "inferred" as const } : h)), 100));
    expect(inferred.confidence.score).toBe(4);
    expect(inferred.confidence.level).toBe("medium");
  });
});

describe("helpers", () => {
  it("median", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});
