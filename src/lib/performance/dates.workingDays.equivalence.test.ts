import { describe, expect, it } from "vitest";
import { computeDefectAgeDays, toJakartaDate } from "@/lib/performance/bugBudgetDomain";
import { DEFAULT_INDONESIAN_HOLIDAYS, workingDays } from "@/lib/performance/dates";

/**
 * Exact-output regression for workingDays, rewritten from a day-by-day walk to arithmetic (the Bug Budget page calls it once per issue).
 * The ORIGINAL implementation is kept here verbatim as the oracle; the new code must agree with it on every input below.
 */
type Cfg = { useIndonesianHolidays: boolean; indonesianHolidays: string[] };

const legacyToUtc = (s: string) => new Date(`${s}T00:00:00Z`);
const legacyDateStr = (d: Date) => d.toISOString().slice(0, 10);
function legacyWorkingDays(start: string, end: string, cfg: Cfg, extraExcluded?: Iterable<string>): number {
  if (end < start) return 0;
  const holidays = cfg.useIndonesianHolidays ? new Set(cfg.indonesianHolidays) : null;
  const extra = extraExcluded ? new Set(extraExcluded) : null;
  let count = 0;
  const d = legacyToUtc(start);
  const endDate = legacyToUtc(end);
  while (d <= endDate) {
    const dow = d.getUTCDay();
    const s = legacyDateStr(d);
    if (dow !== 0 && dow !== 6 && !holidays?.has(s) && !extra?.has(s)) count++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return count;
}

const DAY = 86_400_000;
const ymd = (ms: number) => legacyDateStr(new Date(ms));

/** Deterministic pseudo-random numbers (mulberry32), so a failure is reproducible. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NO_HOLIDAYS: Cfg = { useIndonesianHolidays: false, indonesianHolidays: [] };

describe("workingDays: hand-computed (independent of the oracle)", () => {
  it.each([
    ["2026-01-05", "2026-01-09", 5], // Mon-Fri
    ["2026-01-05", "2026-01-11", 5], // Mon-Sun
    ["2026-01-10", "2026-01-11", 0], // Sat-Sun
    ["2026-01-10", "2026-01-12", 1], // Sat-Mon
    ["2026-01-05", "2026-01-05", 1], // one weekday
    ["2026-01-10", "2026-01-10", 0], // one Saturday
    ["2026-01-05", "2026-01-18", 10], // two full weeks
    ["2026-01-01", "2026-12-31", 261], // 2026 has 261 weekdays
    ["2026-01-10", "2026-01-01", 0], // reversed
  ])("%s..%s = %i", (a, b, n) => {
    expect(workingDays(a, b, NO_HOLIDAYS)).toBe(n);
  });

  it("subtracts a weekday holiday once, ignores a weekend holiday, and counts a duplicate once", () => {
    const cfg: Cfg = { useIndonesianHolidays: true, indonesianHolidays: ["2026-01-07", "2026-01-07", "2026-01-10"] };
    expect(workingDays("2026-01-05", "2026-01-11", cfg)).toBe(4);
    expect(workingDays("2026-01-05", "2026-01-11", cfg, ["2026-01-07", "2026-01-08"])).toBe(3); // 07 is in both lists: still once
  });

  it("ignores the holiday list when the toggle is off", () => {
    const cfg: Cfg = { useIndonesianHolidays: false, indonesianHolidays: ["2026-01-07"] };
    expect(workingDays("2026-01-05", "2026-01-09", cfg)).toBe(5);
  });
});

describe("workingDays === legacy day walk", () => {
  it("agrees on every start/end pair across a leap-day / year boundary, with and without holidays", () => {
    const from = Date.UTC(2023, 11, 20);
    const to = Date.UTC(2024, 2, 10);
    const cfg: Cfg = { useIndonesianHolidays: true, indonesianHolidays: ["2023-12-25", "2024-01-01", "2024-02-10", "2024-02-29", "2024-03-11"] };
    for (let a = from; a <= to; a += DAY) {
      for (let b = a - 3 * DAY; b <= to; b += DAY) {
        expect(workingDays(ymd(a), ymd(b), cfg), `${ymd(a)}..${ymd(b)}`).toBe(legacyWorkingDays(ymd(a), ymd(b), cfg));
        expect(workingDays(ymd(a), ymd(b), NO_HOLIDAYS)).toBe(legacyWorkingDays(ymd(a), ymd(b), NO_HOLIDAYS));
      }
    }
  });

  it("agrees on 6 000 random ranges with random holiday lists, extra exclusions and malformed entries", () => {
    const r = rng(20261116);
    const t0 = Date.UTC(2019, 0, 1);
    for (let i = 0; i < 6_000; i++) {
      const a = t0 + Math.floor(r() * 3000) * DAY;
      const b = a + Math.floor((r() - 0.1) * 900) * DAY; // some reversed, some long
      const mk = () => {
        const n = Math.floor(r() * 30);
        const out: string[] = [];
        for (let k = 0; k < n; k++) {
          const roll = r();
          if (roll < 0.85) out.push(ymd(a + Math.floor((r() * 1000 - 50)) * DAY));
          else if (roll < 0.9) out.push("2026-02-30"); // impossible date that sorts inside many ranges
          else if (roll < 0.95) out.push("2026-1-5"); // not canonical
          else out.push("not a date");
        }
        return out;
      };
      const cfg: Cfg = { useIndonesianHolidays: r() < 0.8, indonesianHolidays: mk() };
      const extra = r() < 0.4 ? mk() : undefined;
      expect(workingDays(ymd(a), ymd(b), cfg, extra), `${ymd(a)}..${ymd(b)} #${i}`).toBe(legacyWorkingDays(ymd(a), ymd(b), cfg, extra));
    }
  }, 30_000); // the oracle walks every day: slow by design, and the suite runs files in parallel

  it("agrees on unparseable and mixed-format endpoints", () => {
    const cfg: Cfg = { useIndonesianHolidays: true, indonesianHolidays: ["2026-01-07"] };
    for (const [a, b] of [["garbage", "2026-01-09"], ["2026-01-05", "garbage"], ["", ""], ["2026-01-05", "2026-01-09T10:00:00"], ["2026-13-01", "2026-14-01"]]) {
      expect(workingDays(a, b, cfg), `${a}..${b}`).toBe(legacyWorkingDays(a, b, cfg));
    }
  });
});

describe("workingDays === legacy day walk: production-shaped inputs", () => {
  const real: Cfg = { useIndonesianHolidays: true, indonesianHolidays: [...DEFAULT_INDONESIAN_HOLIDAYS] };

  it("the shipped Indonesian holiday list: every start day of 2024-2027 against ten range lengths (incl. year ends and leap day)", () => {
    const lengths = [0, 1, 2, 6, 7, 13, 30, 90, 365, 800];
    const from = Date.UTC(2024, 0, 1);
    const to = Date.UTC(2027, 11, 31);
    for (let a = from; a <= to; a += DAY) {
      for (const n of lengths) {
        const b = Math.min(a + n * DAY, to + 400 * DAY);
        expect(workingDays(ymd(a), ymd(b), real), `${ymd(a)}..${ymd(b)}`).toBe(legacyWorkingDays(ymd(a), ymd(b), real));
      }
    }
  });

  it("holidays that fall on a weekend or on the first/last day of the range are handled like the walk", () => {
    for (const h of DEFAULT_INDONESIAN_HOLIDAYS) {
      const t = Date.parse(`${h}T00:00:00Z`);
      for (const [a, b] of [[t, t], [t - DAY, t], [t, t + DAY], [t - 3 * DAY, t + 3 * DAY]]) {
        expect(workingDays(ymd(a), ymd(b), real), `${ymd(a)}..${ymd(b)} around ${h}`).toBe(legacyWorkingDays(ymd(a), ymd(b), real));
      }
    }
  });

  it("century-sized ranges, including the extremes of the calendar", () => {
    for (const [a, b] of [["1900-01-01", "2100-12-31"], ["2000-02-29", "2400-03-01"], ["0001-01-01", "9999-12-31"]]) {
      expect(workingDays(a, b, real), `${a}..${b}`).toBe(legacyWorkingDays(a, b, real));
      expect(workingDays(a, b, NO_HOLIDAYS)).toBe(legacyWorkingDays(a, b, NO_HOLIDAYS));
    }
  }, 60_000);

  it("extraExcluded accepts any iterable (array, Set, one-shot generator) and is read once", () => {
    const leave = ["2026-03-02", "2026-03-03", "2026-03-07", "not-a-date"];
    const gen = (): Iterable<string> => (function* () { yield* leave; })();
    const expected = legacyWorkingDays("2026-03-01", "2026-03-31", real, leave);
    expect(workingDays("2026-03-01", "2026-03-31", real, leave)).toBe(expected);
    expect(workingDays("2026-03-01", "2026-03-31", real, new Set(leave))).toBe(expected);
    expect(workingDays("2026-03-01", "2026-03-31", real, gen())).toBe(expected);
    expect(workingDays("2026-03-01", "2026-03-31", real, [])).toBe(legacyWorkingDays("2026-03-01", "2026-03-31", real, []));
  });

  it("does not mutate its inputs", () => {
    const cfg: Cfg = { useIndonesianHolidays: true, indonesianHolidays: ["2026-03-03"] };
    const leave = ["2026-03-04"];
    workingDays("2026-03-01", "2026-03-31", cfg, leave);
    expect(cfg.indonesianHolidays).toEqual(["2026-03-03"]);
    expect(leave).toEqual(["2026-03-04"]);
  });
});

describe("Bug Budget defect age (the caller that motivated the rewrite) is unchanged across the Jakarta day boundary", () => {
  const cfg: Cfg = { useIndonesianHolidays: true, indonesianHolidays: [...DEFAULT_INDONESIAN_HOLIDAYS] };
  const legacyAge = (createdIso: string, endIso: string | null, nowIso: string) => {
    const created = toJakartaDate(createdIso);
    if (Number(created.slice(0, 4)) < 2024) return endIso ? legacyWorkingDays(created, toJakartaDate(endIso), cfg) : 10;
    return legacyWorkingDays(created, toJakartaDate(endIso ?? nowIso), cfg);
  };
  it("agrees for timestamps either side of 17:00Z (= midnight in Jakarta), open and closed, before and after 2024", () => {
    const now = "2026-11-16T09:00:00.000Z";
    const r = rng(7);
    for (let i = 0; i < 1500; i++) {
      const base = Date.UTC(2022, 0, 1) + Math.floor(r() * 1800) * DAY;
      const created = new Date(base + [16 * 3600e3 + 59 * 60e3, 17 * 3600e3, 17 * 3600e3 + 1, 0, 23 * 3600e3 + 59 * 60e3][i % 5]).toISOString();
      const end = r() < 0.5 ? null : new Date(base + Math.floor(r() * 400) * DAY + [0, 17 * 3600e3, 16 * 3600e3 + 59 * 60e3][i % 3]).toISOString();
      expect(computeDefectAgeDays({ createdIso: created, endIso: end, nowIso: now, holidays: cfg }), `${created} -> ${end}`).toBe(legacyAge(created, end, now));
    }
  });
  it("a resolution before creation is 0, and a pre-2024 open issue is still 10", () => {
    const now = "2026-11-16T09:00:00.000Z";
    expect(computeDefectAgeDays({ createdIso: "2026-03-10T00:00:00Z", endIso: "2026-03-01T00:00:00Z", nowIso: now, holidays: cfg })).toBe(0);
    expect(computeDefectAgeDays({ createdIso: "2023-03-10T00:00:00Z", endIso: null, nowIso: now, holidays: cfg })).toBe(10);
  });
});
